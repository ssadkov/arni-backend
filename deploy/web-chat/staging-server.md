# Стенд веб-чата `chat-staging.arnion.kz`: настройка сервера

Эта инструкция для того, кто настраивает сервер. Стенд — это копия веб-чата: перед выкладкой на `chat.arnion.kz` туда попадает каждый pull request с изменениями в веб-чате. Файлы заливает GitHub Actions по `rsync` поверх SSH, так же как на прод.

**Главное правило: прод `chat.arnion.kz` не трогаем.** Его сайт в nginx, его папку и его SSH-ключ не меняем и не переиспользуем.

## Что нужно получить в итоге

| Что | Значение |
| --- | --- |
| Домен | `chat-staging.arnion.kz` → тот же сервер, что и `chat.arnion.kz` |
| Папка сайта | рядом с продом, например `/var/www/16_arnion/data/www/chat-staging.arnion.kz` |
| HTTPS | действующий сертификат на `chat-staging.arnion.kz` |
| SSH-доступ для деплоя | отдельный ключ, который может писать **только** в папку стенда |

## 1. DNS

Добавить A-запись (и AAAA, если у прода она есть): `chat-staging.arnion.kz` → тот же IP, что у `chat.arnion.kz`.

Проверка:

```
dig +short chat-staging.arnion.kz
dig +short chat.arnion.kz
```

Обе команды должны вернуть один и тот же адрес.

## 2. Сайт в nginx

Создать **новый** сайт для `chat-staging.arnion.kz` со своей папкой и скопировать в него правила сайта `chat.arnion.kz`. Если сервер настроен через панель, сделать это в панели, так же как был создан прод.

Сайт должен уметь три вещи, как прод:

1. Отдавать файлы из папки стенда.
2. На любой неизвестный путь отдавать `index.html`: это одностраничное приложение, и адреса вроде `/plan` должны открываться.
3. Отвечать на `/healthz` текстом `ok`. По этому ответу деплой проверяет, что сайт жив.

Если правила пишутся вручную, минимальный пример:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name chat-staging.arnion.kz;

    root /var/www/16_arnion/data/www/chat-staging.arnion.kz;
    index index.html;

    # ssl_certificate / ssl_certificate_key — как у chat.arnion.kz, но для этого домена

    location = /healthz {
        default_type text/plain;
        return 200 "ok\n";
    }

    location /assets/ {
        try_files $uri =404;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    location / {
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }
}

server {
    listen 80;
    server_name chat-staging.arnion.kz;
    return 301 https://$host$request_uri;
}
```

Затем выпустить сертификат (Let's Encrypt — так же, как для прода), выполнить `nginx -t` и перезагрузить nginx.

Проверка до первого деплоя: положить в папку тестовый файл `index.html` и выполнить

```
curl -fsS https://chat-staging.arnion.kz/healthz     # ok
curl -fsS https://chat-staging.arnion.kz/plan        # содержимое index.html, код 200
```

## 3. SSH-ключ для деплоя

Нужен **новый** ключ, не тот, что для прода. Он должен писать только в папку стенда: даже если ключ утечёт, прод от этого не пострадает.

1. Сгенерировать ключ без пароля:

   ```
   ssh-keygen -t ed25519 -N "" -C "github-actions chat-staging" -f chat_staging_deploy
   ```

2. Добавить `chat_staging_deploy.pub` в `authorized_keys` пользователя, под которым будет идти деплой. Ключ нужно ограничить папкой стенда так же, как ограничен прод-ключ. Если на сервере есть `rrsync`, строка в `authorized_keys` выглядит так:

   ```
   command="rrsync /var/www/16_arnion/data/www/chat-staging.arnion.kz",restrict ssh-ed25519 AAAA... github-actions chat-staging
   ```

   Деплой копирует файлы в «домашнюю» папку ключа (`rsync ... web/dist/ user@host:` — без пути после двоеточия). Поэтому `rrsync` должен указывать прямо на папку сайта.

3. У пользователя должны быть права на запись в эту папку, а nginx должен её читать.

4. Проверка с любой машины, где лежит приватный ключ:

   ```
   mkdir -p /tmp/stagetest && echo ok > /tmp/stagetest/probe.txt
   rsync -az -e "ssh -i chat_staging_deploy -o IdentitiesOnly=yes" /tmp/stagetest/ USER@HOST:
   curl -fsS https://chat-staging.arnion.kz/probe.txt   # ok
   ```

   Затем убедиться, что выйти за пределы папки нельзя: та же команда с путём `USER@HOST:../` должна завершиться ошибкой.

## 4. Передать данные владельцу репозитория

Секреты в GitHub заводит владелец репозитория. Передать ему по защищённому каналу, не в общий чат:

| Секрет GitHub | Что это |
| --- | --- |
| `CHAT_STAGING_SSH_KEY` | содержимое приватного ключа `chat_staging_deploy` целиком, вместе со строками `-----BEGIN/END-----` |
| `CHAT_STAGING_SSH_HOST` | адрес сервера, как у `CHAT_ARNION_SSH_HOST` |
| `CHAT_STAGING_SSH_USER` | пользователь, в `authorized_keys` которого добавлен ключ |

Деплой проверяет ключ сервера через `ssh-keyscan -t ed25519`, поэтому у SSH-сервера должен быть ed25519 host key. У прода он уже есть.

После передачи удалить локальную копию приватного ключа.

## Что делает владелец (для справки)

- Заводит три секрета в GitHub → Settings → Secrets and variables → Actions.
- В Vercel ставит `WEB_APP_ORIGIN=https://chat.arnion.kz,https://chat-staging.arnion.kz` (прод первым) и делает редеплой API.
- Запускает Actions → «Deploy chat-staging.arnion.kz» → Run workflow.

## Как понять, что всё работает

- Деплой в GitHub Actions зелёный, в его сводке есть адрес стенда.
- `https://chat-staging.arnion.kz/build.txt` показывает ветку и коммит.
- `https://chat-staging.arnion.kz/healthz` отвечает `ok`.
- `https://chat.arnion.kz` работает как раньше.
