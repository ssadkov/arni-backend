const STAR = '<svg viewBox="0 0 200 200" aria-hidden="true"><use href="#star"/></svg>';
const STAR_SYMBOL = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="star" viewBox="0 0 200 200"><path fill-rule="evenodd" d="M100 1.5 118.94 54.27 167.18 32.82 145.73 81.06 198.5 100 145.73 118.94 167.18 167.18 118.94 145.73 100 198.5 81.06 145.73 32.82 167.18 54.27 118.94 1.5 100 54.27 81.06 32.82 32.82 81.06 54.27ZM87.63 87.63 62 100 87.63 112.37 100 138 112.37 112.37 138 100 112.37 87.63 100 62Z"/></symbol></svg>';

function attr(value) {
	return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

function money(value, currency, locale) {
	const number = new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'ru-RU', { maximumFractionDigits: 0 }).format(value);
	return `${number}\u00a0${currency}`;
}

function fill(text, values) {
	return text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
}

function scene(item, index) {
	const last = item.done.length;
	const result = item.page
		? `<div class="cafe"><strong>${item.page.title}</strong><p>${item.page.text}</p>${item.page.menu.map(row => `<span>${row}</span>`).join('')}</div>`
		: `<dl>${item.rows.map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join('')}</dl>`;
	return `<div class="app"${index ? ' hidden' : ''}>
            <header>${STAR}Arni</header>
            <div class="files"><b>${item.folder}</b><ul>${item.files.map(file => `<li>${file}</li>`).join('')}<li class="new" style="--i:${last}">${item.output}</li></ul></div>
            <div class="talk"><p class="ask">${item.task}</p><ul class="did">${item.done.map((step, i) => `<li style="--i:${i}">${step}</li>`).join('')}</ul><div class="out" style="--i:${last}"><b>${item.output}</b>${result}</div></div>
          </div>`;
}

function planCard(plan, { site, locale, t, tariffs, pick }) {
	const name = pick(plan.name, locale);
	const note = pick(plan.note, locale);
	if (plan.kind === 'free') {
		return `<li><h3>${name}</h3><div class="sum">${money(0, '₽', locale)}</div>
        <div class="get"><div><span>${t.freeModels}</span><b>${t.freeLimit}</b></div><div><span>${t.freeApps}</span><b>${t.freeAll}</b></div></div>
        <p>${note}</p><a class="btn line" href="#task" data-try>${t.startFree}</a></li>`;
	}
	const price = (value, period, label) => {
		const approx = site.showKzt ? `<small class="approx"> ≈ ${money(Math.round(value * tariffs.rubToKzt / 100) * 100, '₸', locale)}</small>` : '';
		return `<div data-period="${period}"${period === 'y' ? ' hidden' : ''}><div class="sum">${money(value, '₽', locale)} <small>${label}</small></div>${approx}</div>`;
	};
	return `<li${plan.featured ? ' class="main"' : ''}><h3>${name}</h3>${price(plan.priceMonthlyRub, 'm', t.perMonth)}${price(plan.priceYearlyRub, 'y', t.perYear)}
        <div class="get"><div><span>${t.credit}</span><b>${money(plan.creditRub, '₽', locale)}</b></div><div><span>${t.bonus}</span><b>+${money(plan.bonusRub, '₽', locale)}</b></div></div>
        <p>${note}</p><a class="btn ${plan.featured ? 'sun' : 'line'}" data-goal="plan_${plan.id}" href="${site.chatUrl}#plan">${fill(t.choose, { name })}</a></li>`;
}

/** Renders the home page. `page` carries the links and shared markup that build.mjs owns. */
export function renderHome({ site, locale, t, shared, tariffs, downloads, page, pick }) {
	const { assets } = page;
	const plans = tariffs.plans.filter(plan => plan.kind !== 'seats');
	const seats = tariffs.plans.find(plan => plan.kind === 'seats');
	const plan = id => tariffs.plans.find(item => item.id === id);
	const file = (product, id) => downloads[product].files.find(item => item.id === id).url;
	const win = file('arni', 'win-x64');
	const macArm = file('arniCode', 'mac-arm64');
	const link = (kind, goal, href, label) => `<a class="btn${kind}" data-goal="${goal}" href="${href}">${label}</a>`;
	const chat = kind => link(kind, 'open_chat', site.chatUrl, t.openChat);
	const mail = `<a href="mailto:${site.support.email}">${site.support.email}</a>`;
	const models = { start: plan('arni').models.join(', '), pro: plan('arni-pro').models.join(', ') };
	const data = {
		metrikaId: site.metrikaId ? Number(site.metrikaId) : undefined,
		empty: t.empty, copied: t.copied, copyManually: t.copyManually,
		nextApp: t.nextApp, nextBrowser: t.nextBrowser, windowsNote: t.windowsNote,
	};
	return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.title}</title>
  <meta name="description" content="${attr(t.description)}">
  <link rel="canonical" href="${page.canonical}">
${page.hreflang}
  <link rel="icon" href="${assets}arni-star.svg" type="image/svg+xml">
  <link rel="alternate icon" href="${assets}arni-mark.png" type="image/png">
  <link rel="stylesheet" href="${assets}home.css">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700&amp;display=swap" media="print" onload="this.media='all'">
  ${page.metrika}
</head>
<body>
  <a class="skip" href="#main">${shared.skip}</a>
  ${STAR_SYMBOL}
  <div class="hero"><svg viewBox="0 0 200 200" aria-hidden="true"><use href="#star"/></svg>
    <div class="wrap">
      <header class="bar">
        <a class="logo" href="${page.home}">${STAR}Arni</a>
        <nav aria-label="${t.navLabel}"><a class="hide" href="#tasks">${t.navTasks}</a><a class="hide" href="#pricing">${t.navPricing}</a><a class="hide" href="#download">${t.navDownload}</a><a class="hide" href="#faq">${t.navFaq}</a></nav>
        ${page.languages}
        <a class="in" data-goal="open_chat" href="${site.chatUrl}">${t.signIn}</a>
      </header>
      <main class="first" id="main">
        <div>
          <h1>${t.heroTitle}</h1>
          <p class="lead">${t.heroLead}</p>
          <form id="form"><label for="task">${t.taskLabel}</label><textarea id="task" class="ym-disable-keys ym-hide-content" maxlength="2000" placeholder="${attr(t.taskPlaceholder)}"></textarea><button class="btn sun">${t.tryFree}</button><p>${t.signInNote}</p></form>
        </div>
        <div>
          <div class="pick" id="pick" role="group" aria-label="${t.examplesLabel}">${t.scenes.map((item, i) => `<button type="button" data-k="${i}" data-task="${attr(item.task)}" aria-pressed="${i === 0}">${item.name}</button>`).join('')}</div>
          <div id="scenes" aria-live="polite">${t.scenes.map(scene).join('')}</div>
          <p class="note">${t.exampleNote}</p>
        </div>
      </main>
    </div>
  </div>

  <div class="light">
  <section class="band" id="tasks"><div class="wrap">
    <h2>${t.tasksTitle}</h2><p class="lead">${t.tasksLead}</p>
    <ul class="jobs" id="jobs">${t.jobs.map((job, i) => `<li><button type="button" data-k="${i}" data-task="${attr(job.task)}"><b>${job.name}</b><span>${job.text}</span><i>${t.select}</i></button></li>`).join('')}</ul>
  </div></section>

  <section class="band time"><div class="wrap">
    <h2>${t.scheduleTitle}</h2><p class="lead">${t.scheduleLead}</p>
    <ul class="week">${t.days.map((day, i) => `<li><b>${day}</b><span>${t.daily}</span>${i === 0 ? `<span class="big">${t.weekly}</span>` : i === 3 ? `<span class="big">${t.prices}</span>` : ''}</li>`).join('')}</ul>
    <div class="facts">${t.facts.map(fact => `<div><h3>${fact.title}</h3><p>${fact.text}</p></div>`).join('')}</div>
  </div></section>

  <section class="band"><div class="wrap safe">
    <figure class="confirm" aria-label="${attr(t.confirmLabel)}"><p>${t.confirmTitle}</p><div class="diff"><p><del>${t.confirmBefore}</del></p><p><ins>${t.confirmAfter}</ins></p></div><div class="fake" aria-hidden="true"><span>${t.allow}</span><span>${t.decline}</span></div></figure>
    <div><h2>${t.controlTitle}</h2><ul class="rules">${t.rules.map(rule => `<li><h3>${rule.title}</h3><p>${rule.text}</p></li>`).join('')}</ul></div>
  </div></section>

  <section class="band price" id="pricing"><div class="wrap">
    <div class="top"><div><h2>${t.pricingTitle}</h2><p class="lead">${t.pricingLead}</p></div><div class="per" id="per" role="group" aria-label="${t.periodLabel}"><button type="button" data-p="m" aria-pressed="true">${t.month}</button><button type="button" data-p="y" aria-pressed="false">${t.year}</button></div></div>
    <ul class="plans">
      ${plans.map(item => planCard(item, { site, locale, t, tariffs, pick })).join('\n      ')}
    </ul>
    <p class="team-plan">${t.limits}</p>
    <p class="team-plan">${fill(t.company, { price: money(seats.pricePerSeatMonthlyRub, '₽', locale), seats: seats.minSeats, mail })}${site.showKzt ? ` ${t.kztNote}` : ''}</p>
  </div></section>

  <section class="band" id="download"><div class="wrap">
    <h2>${t.appsTitle}</h2>
    <ul class="apps">
      <li id="arni-download"><h3>Arni</h3><p>${t.arniText}</p><div>${link('', 'download_arni', win, t.downloadWindows)}${link(' line', 'download_arni', file('arni', 'win-x86'), t.bit32)}</div></li>
      <li id="code-download"><h3>ArniCode</h3><p>${t.codeText}</p><div>${link(' line', 'download_arnicode', file('arniCode', 'win-x64'), 'Windows')}${link(' line', 'download_arnicode', macArm, t.macArm)}</div></li>
      <li><h3>${t.chatName}</h3><p>${t.chatText}</p><div>${chat(' line')}</div></li>
    </ul>
  </div></section>

  <section class="band faq" id="faq"><div class="wrap two">
    <div><h2>${t.faqTitle}</h2>${t.faq.map((item, i) => `
      <details${i === 0 ? ' open' : ''}><summary>${item.q}</summary><p>${fill(item.a, models)}</p></details>`).join('')}
    </div>
    <div id="team"><h2>${shared.teamTitle}</h2>
      <ul class="who">
        <li><img src="${assets}sergei-sadkov.jpg" width="104" height="120" alt="" loading="lazy"><div><h3>${shared.teamSergei}</h3><p>${shared.teamSergeiText}</p></div></li>
        <li><img src="${assets}konstantin-sheremetev.png" width="104" height="120" alt="" loading="lazy"><div><h3>${shared.teamKostya}</h3><p>${shared.teamKostyaText}</p></div></li>
      </ul>
      <p class="more"><a href="${page.team}">${shared.teamMore}</a><br>${t.question} ${mail}</p>
    </div>
  </div></section>
  </div>

  <section class="band end"><div class="wrap"><h2>${t.endTitle}</h2><a class="btn sun" href="#task" data-try>${t.endButton}</a></div></section>
  <footer><div class="wrap"><span>${pick(site.legal.shortName, locale)}, ${pick(site.legal.idLabel, locale)} ${site.legal.idValue}</span><a href="${page.contacts}">${shared.contactsLink}</a></div></footer>

  <dialog id="dlg" aria-labelledby="dt"><h2 id="dt"></h2><blockquote id="dq" class="ym-hide-content"></blockquote><p id="dp"></p>
    <div id="go">
      <div class="go" data-system="windows">${link('', 'download_arni', win, t.getArni)}${chat(' line')}</div>
      <div class="go" data-system="mac">${link('', 'download_arnicode', macArm, t.getMacArm)}${chat(' line')}</div>
      <div class="go" data-system="browser">${chat('')}</div>
    </div>
    <small id="ds"></small><button class="x" id="dx" type="button">${t.back}</button></dialog>
  <script type="application/json" id="home-data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
  <script src="${assets}home.js"></script>
</body>
</html>
`;
}
