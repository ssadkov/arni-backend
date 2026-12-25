{
	const byId = id => document.getElementById(id);
	const config = JSON.parse(byId('home-data').textContent);
	const task = byId('task');
	const dialog = byId('dlg');

	/** Sends a Yandex Metrika goal. The task text is never part of it. */
	const goal = (name, params) => {
		if (config.metrikaId && typeof window.ym === 'function') {
			window.ym(config.metrikaId, 'reachGoal', name, params);
		}
	};

	const focusTask = () => {
		byId('form').scrollIntoView({ block: 'center' });
		task.focus({ preventScroll: true });
	};

	byId('pick').addEventListener('click', event => {
		const button = event.target.closest('button');
		if (!button) { return; }
		const index = Number(button.dataset.k);
		[...byId('pick').children].forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)));
		[...byId('scenes').children].forEach((scene, i) => {
			scene.hidden = i !== index;
			scene.classList.toggle('play', i === index);
		});
		task.value = button.dataset.task;
		goal('example_pick', { example: index + 1 });
	});

	byId('jobs').addEventListener('click', event => {
		const button = event.target.closest('button');
		if (!button) { return; }
		task.value = button.dataset.task;
		goal('job_pick', { job: Number(button.dataset.k) + 1 });
		focusTask();
	});

	byId('per').addEventListener('click', event => {
		const button = event.target.closest('button');
		if (!button) { return; }
		for (const item of byId('per').children) { item.setAttribute('aria-pressed', String(item === button)); }
		for (const price of document.querySelectorAll('[data-period]')) { price.hidden = price.dataset.period !== button.dataset.p; }
	});

	document.addEventListener('click', event => {
		const link = event.target.closest('a');
		if (!link) { return; }
		if (link.dataset.goal) { goal(link.dataset.goal); }
		if (link.hasAttribute('data-try')) {
			event.preventDefault();
			focusTask();
		}
	});

	const agent = navigator.userAgent;
	const system = /Android|iPhone|iPad|Mobile/.test(agent) ? 'browser' : /Mac/.test(agent) ? 'mac' : /Windows/.test(agent) ? 'windows' : 'browser';

	byId('form').addEventListener('submit', async event => {
		event.preventDefault();
		const text = task.value.trim();
		if (!text) {
			task.placeholder = config.empty;
			task.focus();
			return;
		}
		let copied = true;
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			copied = false;
		}
		goal('task_submit', { system });
		byId('dt').textContent = copied ? config.copied : config.copyManually;
		byId('dq').textContent = text;
		byId('dp').textContent = system === 'browser' ? config.nextBrowser : config.nextApp;
		byId('ds').textContent = system === 'windows' ? config.windowsNote : '';
		for (const group of byId('go').children) { group.hidden = group.dataset.system !== system; }
		dialog.showModal();
	});
	byId('dx').addEventListener('click', () => dialog.close());
}
