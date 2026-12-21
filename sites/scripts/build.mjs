import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shared = join(root, 'shared');
const dist = join(root, 'dist');

const downloads = JSON.parse(readFileSync(join(shared, 'downloads.json'), 'utf8'));
const tariffs = JSON.parse(readFileSync(join(shared, 'tariffs.json'), 'utf8'));
const sites = JSON.parse(readFileSync(join(shared, 'sites.json'), 'utf8'));
const copyAll = JSON.parse(readFileSync(join(shared, 'copy.json'), 'utf8'));

const LANG_LABEL = { ru: 'RU', kk: 'ҚАЗ', en: 'EN' };
const LANG_NAME = { ru: 'Русский', kk: 'Қазақша', en: 'English' };

function pick(map, locale) {
	if (!map) return '';
	if (typeof map === 'string') return map;
	return map[locale] ?? map.ru ?? Object.values(map)[0] ?? '';
}

function moneyRub(value, locale) {
	if (value === 0) return pick({ ru: 'Бесплатно', kk: 'Тегін', en: 'Free' }, locale);
	return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'ru-RU', {
		style: 'currency',
		currency: 'RUB',
		maximumFractionDigits: 0,
	}).format(value);
}

function moneyKzt(valueRub, rate, locale) {
	const amount = Math.round(valueRub * rate / 100) * 100;
	return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'ru-RU', {
		style: 'currency',
		currency: 'KZT',
		maximumFractionDigits: 0,
	}).format(amount);
}

function assetPrefix(site, locale, page) {
	const isDefault = locale === site.defaultLocale;
	const depth = page === 'home' ? (isDefault ? 0 : 1) : (isDefault ? 1 : 2);
	return depth === 0 ? './assets/' : `${'../'.repeat(depth)}assets/`;
}

function absPath(site, locale, page) {
	const isDefault = locale === site.defaultLocale;
	if (page === 'home') return isDefault ? `${site.host}/` : `${site.host}/${locale}/`;
	if (page === 'contacts') return isDefault ? `${site.host}/contacts/` : `${site.host}/${locale}/contacts/`;
	if (page === 'team') {
		if (isDefault) return site.id === 'kz' ? `${site.host}/o-kompanii-arnion/` : `${site.host}/team/`;
		return `${site.host}/${locale}/team/`;
	}
	return `${site.host}/`;
}

function relativeTo(site, fromLocale, fromPage, toLocale, toPage) {
	const fromDefault = fromLocale === site.defaultLocale;
	const toDefault = toLocale === site.defaultLocale;
	const depth = fromPage === 'home' ? (fromDefault ? 0 : 1) : (fromDefault ? 1 : 2);
	const up = depth === 0 ? './' : '../'.repeat(depth);
	if (toPage === 'home') return toDefault ? `${up}index.html` : `${up}${toLocale}/index.html`;
	if (toPage === 'contacts') return toDefault ? `${up}contacts/index.html` : `${up}${toLocale}/contacts/index.html`;
	if (toPage === 'team') {
		if (toDefault) return site.id === 'kz' ? `${up}o-kompanii-arnion/index.html` : `${up}team/index.html`;
		return `${up}${toLocale}/team/index.html`;
	}
	return `${up}index.html`;
}

function hreflangLinks(site, locale, page) {
	if (!site.showLanguages) return '';
	return site.locales.map(code => {
		return `  <link rel="alternate" hreflang="${code}" href="${absPath(site, code, page)}">`;
	}).concat(`  <link rel="alternate" hreflang="x-default" href="${absPath(site, site.defaultLocale, page)}">`).join('\n');
}

function languageNav(site, locale, page, t) {
	if (!site.showLanguages) return '';
	const links = site.locales.map(code => {
		const current = code === locale ? ' aria-current="page"' : '';
		return `<a href="${relativeTo(site, locale, page, code, page)}" lang="${code}" hreflang="${code}" aria-label="${LANG_NAME[code]}"${current}>${LANG_LABEL[code]}</a>`;
	}).join('\n          ');
	return `<nav class="languages" aria-label="${t.langLabel}">
          ${links}
        </nav>`;
}

function metrika(site) {
	if (!site.metrikaId) return '';
	return `<!-- Yandex.Metrika counter -->
<script type="text/javascript">
  (function(m,e,t,r,i,k,a){
    m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};
    m[i].l=1*new Date();
    for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
    k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)
  })(window, document,'script','https://mc.yandex.ru/metrika/tag.js?id=${site.metrikaId}', 'ym');
  ym(${site.metrikaId}, 'init', {ssr:true, webvisor:true, clickmap:true, ecommerce:"dataLayer", referrer: document.referrer, url: location.href, accurateTrackBounce:true, trackLinks:true});
</script>
<noscript><div><img src="https://mc.yandex.ru/watch/${site.metrikaId}" style="position:absolute; left:-9999px;" alt="" /></div></noscript>
<!-- /Yandex.Metrika counter -->`;
}

function downloadButtons(product, locale, t) {
	const buttons = product.files.map(file => {
		return `<a class="download-link" href="${file.url}">${pick(file.label, locale)} <span aria-hidden="true">↓</span></a>`;
	}).join('\n            ');
	return `${buttons}
            <a class="text-link release-link" href="${product.releasesUrl}">${t.releases} <span aria-hidden="true">↗</span></a>`;
}

function planPriceBlock(site, plan, locale, t) {
	if (plan.kind === 'free' || plan.priceRub === 0) {
		return `<p class="pricing-price">${t.pricingFree}</p>`;
	}
	if (plan.kind === 'seats') {
		const monthly = moneyRub(plan.pricePerSeatMonthlyRub, locale);
		const kzt = site.showKzt
			? `<small>${t.pricingApprox} ${moneyKzt(plan.pricePerSeatMonthlyRub, tariffs.rubToKzt, locale)} ${t.pricingPerSeatMonth}</small>`
			: `<small>${t.pricingPerSeatMonth}</small>`;
		return `<p class="pricing-price">${t.pricingFrom} ${monthly}${kzt}</p>`;
	}
	const monthly = moneyRub(plan.priceMonthlyRub, locale);
	const yearly = moneyRub(plan.priceYearlyRub, locale);
	const kztMonthly = site.showKzt
		? `${t.pricingApprox} ${moneyKzt(plan.priceMonthlyRub, tariffs.rubToKzt, locale)} · `
		: '';
	const kztYearly = site.showKzt
		? ` · ${t.pricingApprox} ${moneyKzt(plan.priceYearlyRub, tariffs.rubToKzt, locale)}`
		: '';
	return `<p class="pricing-price">${monthly}<small>${kztMonthly}${t.pricingPerMonth}</small><small class="pricing-year">${yearly} ${t.pricingPerYear}${kztYearly}</small></p>`;
}

function pricingCards(site, locale, t) {
	return tariffs.plans.map(plan => {
		const featured = plan.featured ? ' featured' : '';
		const features = (plan.features[locale] || plan.features.ru).map(item => `<li>${item}</li>`).join('');
		const buttonClass = plan.featured ? 'button button-primary' : 'button button-quiet';
		const ctaHref = plan.kind === 'subscription' ? `${site.chatUrl.replace(/\/?$/, '/')}#plan` : site.chatUrl;
		return `<article class="pricing-card${featured}">
          <div>
            <h3>${pick(plan.name, locale)}</h3>
            <p class="pricing-blurb">${pick(plan.blurb, locale)}</p>
          </div>
          ${planPriceBlock(site, plan, locale, t)}
          <ul class="pricing-features">${features}</ul>
          <a class="${buttonClass}" href="${ctaHref}">${pick(plan.cta, locale)} <span aria-hidden="true">↗</span></a>
        </article>`;
	}).join('\n        ');
}

function renderHome(site, locale) {
	const t = copyAll[locale];
	const assets = assetPrefix(site, locale, 'home');
	const teamHref = relativeTo(site, locale, 'home', locale, 'team');
	const contactsHref = relativeTo(site, locale, 'home', locale, 'contacts');
	const home = relativeTo(site, locale, 'home', locale, 'home');
	return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.title}</title>
  <meta name="description" content="${t.description}">
  <link rel="canonical" href="${absPath(site, locale, 'home')}">
${hreflangLinks(site, locale, 'home')}
  <link rel="icon" href="${assets}arni-star.svg" type="image/svg+xml">
  <link rel="alternate icon" href="${assets}arni-mark.png" type="image/png">
  <link rel="stylesheet" href="${assets}site.css">
  ${metrika(site)}
</head>
<body>
  <a class="skip-link" href="#main">${t.skip}</a>
  <div class="masthead">
    <header class="shell topbar">
      <a class="brand" href="${home}"><img src="${assets}arni-star.svg" alt="" width="34" height="34"><span>Arni</span></a>
      <nav class="section-nav" aria-label="${locale === 'en' ? 'Main navigation' : locale === 'kk' ? 'Негізгі навигация' : 'Основная навигация'}">
        <a href="#products">${t.navProducts}</a>
        <a href="#pricing">${t.navPricing}</a>
        <a href="#download">${t.navDownload}</a>
        <a href="#team">${t.navTeam}</a>
      </nav>
      <div class="topbar-actions">
        ${languageNav(site, locale, 'home', t)}
        <a class="sign-in" href="${site.chatUrl}">${t.signIn} <span aria-hidden="true">↗</span></a>
      </div>
    </header>
  </div>
  <main id="main">
  <div class="masthead">
    <div class="shell hero">
      <div class="hero-copy">
        <h1>${t.heroTitleBefore}<em>${t.heroTitleEm}</em></h1>
        <p>${t.heroLead}</p>
        <div class="hero-actions">
          <a class="button button-primary" href="${site.chatUrl}">${t.openChat} <span aria-hidden="true">↗</span></a>
          <a class="button button-quiet" href="#download">${t.downloadApps} <span aria-hidden="true">↓</span></a>
        </div>
      </div>
      <figure class="product-figure">
        <div class="app-window">
          <div class="app-title"><img src="${assets}arni-star.svg" alt="" width="20" height="20"> Arni Code</div>
          <img class="app-shot" src="${assets}arni-code-start.png" width="850" height="430" alt="${t.shotAlt}">
        </div>
        <figcaption>${t.shotCaption}</figcaption>
      </figure>
    </div>
  </div>
  <section class="section shell" id="products">
    <h2>${t.productsTitle}</h2>
    <div class="products">
        <article class="product">
          <p class="eyebrow">${t.chatEyebrow}</p>
          <h3>${t.chatName}</h3>
          <p>${t.chatText}</p>
          <a class="text-link" href="${site.chatUrl}">${t.openChat} <span aria-hidden="true">↗</span></a>
        </article>
        <article class="product">
          <p class="eyebrow">${t.arniEyebrow}</p>
          <h3>${t.arniName}</h3>
          <p>${t.arniText}</p>
          <a class="text-link" href="#arni-download">${t.arniDownload} <span aria-hidden="true">↓</span></a>
        </article>
        <article class="product">
          <p class="eyebrow">${t.codeEyebrow}</p>
          <h3>${t.codeName}</h3>
          <p>${t.codeText}</p>
          <a class="text-link" href="#code-download">${t.codeDownload} <span aria-hidden="true">↓</span></a>
        </article>
    </div>
    <div class="model-access">
      <h3>${t.modelsTitle}</h3>
      <p>${site.showKzt ? t.modelsPayRubKzt : t.modelsPayRub}</p>
    </div>
  </section>
  <section class="section shell pricing-section" id="pricing">
    <h2>${t.pricingTitle}</h2>
    <p class="section-intro">${t.pricingIntro}</p>
    <div class="pricing-grid">
        ${pricingCards(site, locale, t)}
    </div>
  </section>
  <section class="section download-section" id="download">
    <div class="shell">
      <h2>${t.downloadTitle}</h2>
      <p class="section-intro">${t.downloadIntro}</p>
      <div class="download-list">
        <article class="download-row" id="arni-download">
          <div><h3>${downloads.arni.name}</h3><p>${t.arniBlurb}</p></div>
          <div class="download-actions">
            ${downloadButtons(downloads.arni, locale, t)}
          </div>
        </article>
        <article class="download-row" id="code-download">
          <div><h3>${downloads.arniCode.name}</h3><p>${t.codeBlurb}</p></div>
          <div class="download-actions">
            ${downloadButtons(downloads.arniCode, locale, t)}
          </div>
        </article>
      </div>
    </div>
  </section>
  <section class="section shell team-section" id="team">
    <div>
      <h2>${t.teamTitle}</h2>
      <div class="team-preview">
        <div class="team-preview-person">
          <img class="portrait" src="${assets}sergei-sadkov.jpg" width="56" height="56" alt="" loading="lazy">
          <div><h3>${t.teamSergei}</h3><p>${t.teamSergeiText}</p></div>
        </div>
        <div class="team-preview-person">
          <img class="portrait" src="${assets}konstantin-sheremetev.png" width="56" height="56" alt="" loading="lazy">
          <div><h3>${t.teamKostya}</h3><p>${t.teamKostyaText}</p></div>
        </div>
      </div>
      <a class="text-link" href="${teamHref}">${t.teamMore} <span aria-hidden="true">↗</span></a>
    </div>
    <div class="team-contact">
      <h3>${t.supportTitle}</h3>
      <a class="text-link" href="mailto:${site.support.email}">${site.support.email} <span aria-hidden="true">↗</span></a>
      ${site.support.phone ? `<a class="text-link" href="${site.support.phoneHref}">${site.support.phone}</a>` : ''}
    </div>
  </section>
  </main>
  <footer class="site-footer">
    <div class="shell footer-inner">
      <p>${pick(site.legal.shortName, locale)} · ${pick(site.legal.country, locale)}<br><span>${pick(site.legal.idLabel, locale)} ${site.legal.idValue}</span></p>
      <a class="text-link" href="${contactsHref}">${t.contactsLink} <span aria-hidden="true">↗</span></a>
    </div>
  </footer>
</body>
</html>
`;
}

function renderContacts(site, locale) {
	const t = copyAll[locale];
	const assets = assetPrefix(site, locale, 'contacts');
	const home = relativeTo(site, locale, 'contacts', locale, 'home');
	const extras = (site.legal.extra || []).map(row => {
		return `        <dt>${pick(row.label, locale)}</dt>
        <dd>${row.value}</dd>`;
	}).join('\n');
	return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.contactsTitle} · Arni</title>
  <link rel="canonical" href="${absPath(site, locale, 'contacts')}">
${hreflangLinks(site, locale, 'contacts')}
  <link rel="icon" href="${assets}arni-star.svg" type="image/svg+xml">
  <link rel="alternate icon" href="${assets}arni-mark.png" type="image/png">
  <link rel="stylesheet" href="${assets}site.css">
  ${metrika(site)}
</head>
<body>
  <main class="shell contact-page">
    <a class="text-link" href="${home}"><span aria-hidden="true">←</span> ${t.contactsHome}</a>
    <h1>${t.contactsTitle}</h1>
    <section aria-labelledby="support">
      <h2 id="support">${t.contactsHeading}</h2>
      <div class="contact-links">
        <a class="text-link" href="mailto:${site.support.email}">${site.support.email}</a>
        ${site.support.phone ? `<a class="text-link" href="${site.support.phoneHref}">${site.support.phone}</a>` : ''}
      </div>
      ${site.support.phone && site.support.hours ? `<p>${pick(site.support.hours, locale)}</p>` : ''}
    </section>
    <section aria-labelledby="company">
      <h2 id="company">${t.companyHeadingPrefix}${pick(site.legal.shortName, locale)}</h2>
      <dl>
        <dt>${t.legalEntity}</dt>
        <dd>${pick(site.legal.shortName, locale)}</dd>
        <dt>${pick(site.legal.idLabel, locale)}</dt>
        <dd>${site.legal.idValue}</dd>
        <dt>${t.legalAddress}</dt>
        <dd>${pick(site.legal.address, locale)}</dd>
        <dt>${t.bankLabel}</dt>
        <dd>${pick(site.legal.bank, locale)}</dd>
        <dt>${pick(site.legal.accountLabel, locale)}</dt>
        <dd>${site.legal.accountValue}</dd>
        <dt>${pick(site.legal.bikLabel, locale)}</dt>
        <dd>${site.legal.bikValue}</dd>
${extras}
      </dl>
    </section>
  </main>
</body>
</html>
`;
}

function renderTeam(site, locale) {
	const t = copyAll[locale];
	const assets = assetPrefix(site, locale, 'team');
	const home = relativeTo(site, locale, 'team', locale, 'home');
	const contacts = relativeTo(site, locale, 'team', locale, 'contacts');
	return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.teamPageTitle}</title>
  <meta name="description" content="${t.teamPageDescription}">
  <link rel="canonical" href="${absPath(site, locale, 'team')}">
${hreflangLinks(site, locale, 'team')}
  <link rel="icon" href="${assets}arni-star.svg" type="image/svg+xml">
  <link rel="alternate icon" href="${assets}arni-mark.png" type="image/png">
  <link rel="stylesheet" href="${assets}site.css">
  ${metrika(site)}
</head>
<body>
  <a class="skip-link" href="#main">${t.skip}</a>
  <div class="masthead">
    <header class="shell team-topbar">
      <a class="brand" href="${home}"><img src="${assets}arni-star.svg" alt="" width="34" height="34"><span>Arni</span></a>
      ${languageNav(site, locale, 'team', t)}
    </header>
  </div>
  <main id="main">
    <div class="masthead">
      <div class="shell team-hero">
        <a class="text-link team-back" href="${home}#team"><span aria-hidden="true">←</span> ${t.backHome}</a>
        <h1>${t.teamPageTitle}</h1>
        <p>${t.teamPageLead}</p>
      </div>
    </div>
    <div class="shell profiles">
      <article class="profile">
        <header class="profile-head">
          <img class="portrait" src="${assets}sergei-sadkov.jpg" width="112" height="112" alt="">
          <div>
            <h2>${t.teamSergei}</h2>
            <p>${t.sergeiRole}</p>
          </div>
        </header>
        <p class="profile-bio">${t.sergeiBio}</p>
        <ul class="profile-results">
          <li>
            <p>${t.sergeiHack}</p>
            <a class="text-link" href="https://devfolio.co/projects/yield-ai-8e7b">${t.sergeiHackLink} <span aria-hidden="true">↗</span></a>
          </li>
          <li>
            <p>${t.sergeiTenge}</p>
            <a class="text-link" href="https://sadkov.info/">${t.sergeiTengeLink} <span aria-hidden="true">↗</span></a>
          </li>
        </ul>
      </article>
      <article class="profile">
        <header class="profile-head">
          <img class="portrait" src="${assets}konstantin-sheremetev.png" width="112" height="112" alt="">
          <div>
            <h2>${t.teamKostya}</h2>
            <p>${t.kostyaRole}</p>
          </div>
        </header>
        <p class="profile-bio">${t.kostyaBio}</p>
        <ul class="profile-results">
          <li>
            <p>${t.kostyaBuran}</p>
            <a class="text-link" href="https://arnion.ru/o-kompanii-arnion/">${t.kostyaBuranLink} <span aria-hidden="true">↗</span></a>
          </li>
          <li>
            <p>${t.kostyaThesis}</p>
            <a class="text-link" href="https://www.sheremetev.info/programmirovanie-na-cursor/">${t.kostyaThesisLink} <span aria-hidden="true">↗</span></a>
          </li>
        </ul>
      </article>
    </div>
    <section class="section team-story">
      <div class="shell">
        <h2>${t.storyTitle}</h2>
        <p class="section-intro">${t.storyText}</p>
        <a class="text-link" href="https://www.sheremetev.info/programmirovanie-na-cursor/">${t.storyLink} <span aria-hidden="true">↗</span></a>
      </div>
    </section>
  </main>
  <footer class="site-footer">
    <div class="shell footer-inner">
      <a class="text-link" href="${home}">Arni</a>
      <a class="text-link" href="${contacts}">${t.contactsLink} <span aria-hidden="true">↗</span></a>
    </div>
  </footer>
</body>
</html>
`;
}

function writePage(filePath, html) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, html.trimStart());
}

/**
 * Arni Code identifies itself to MCP OAuth servers without dynamic client
 * registration (such as Tilda) by this URL: `authClientIdMetadataUrl` in
 * arni-code/product.json. client_id must equal the URL the document is served at.
 */
function writeOAuthClientMetadata(site, out) {
	const metadata = {
		client_id: `${site.host}/oauth/client-metadata.json`,
		client_name: 'Arni Code',
		client_uri: `${site.host}/`,
		logo_uri: `${site.host}/assets/arni-mark.png`,
		application_type: 'native',
		grant_types: ['authorization_code', 'refresh_token'],
		response_types: ['code'],
		token_endpoint_auth_method: 'none',
		// The loopback port Arni Code listens on for the OAuth redirect.
		redirect_uris: ['http://127.0.0.1:33418/'],
	};
	mkdirSync(join(out, 'oauth'), { recursive: true });
	writeFileSync(join(out, 'oauth', 'client-metadata.json'), `${JSON.stringify(metadata, undefined, 2)}\n`);
}

function buildSite(site) {
	const out = join(dist, site.id);
	mkdirSync(out, { recursive: true });
	cpSync(join(shared, 'assets'), join(out, 'assets'), { recursive: true });
	if (site.oauthClientMetadata) {
		writeOAuthClientMetadata(site, out);
	}

	for (const locale of site.locales) {
		const isDefault = locale === site.defaultLocale;
		const homeFile = isDefault ? join(out, 'index.html') : join(out, locale, 'index.html');
		const contactsFile = isDefault ? join(out, 'contacts', 'index.html') : join(out, locale, 'contacts', 'index.html');
		const teamFile = isDefault
			? join(out, site.id === 'kz' ? 'o-kompanii-arnion' : 'team', 'index.html')
			: join(out, locale, 'team', 'index.html');
		writePage(homeFile, renderHome(site, locale));
		writePage(contactsFile, renderContacts(site, locale));
		writePage(teamFile, renderTeam(site, locale));
	}
}

rmSync(dist, { recursive: true, force: true });
for (const site of Object.values(sites)) {
	buildSite(site);
}

writeFileSync(join(dist, 'README.txt'), `Generated by sites/scripts/build.mjs
- dist/kz → upload to Goodhost document root for arnion.kz
- dist/ru → document root for code.arnion.ru
`);

console.log(`Built sites: ${Object.keys(sites).join(', ')}`);
