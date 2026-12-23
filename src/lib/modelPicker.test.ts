import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFreeModelId, pickFreeModels } from './modelPicker.ts';

test('a new chat starts on the first free model that is not red, never on a paid one', () => {
	assert.deepEqual(
		[
			defaultFreeModelId([{ id: 'a:free', light: 'red' }, { id: 'b:free', light: 'green' }, { id: 'c:free' }]),
			defaultFreeModelId([{ id: 'a:free', light: 'red' }, { id: 'b:free', light: 'red' }]),
			defaultFreeModelId([]),
		],
		['b:free', 'a:free', undefined],
	);
});

test('the picker lists one model per free family and never fills in the hidden ones', () => {
	const ids = (models: string[]) => pickFreeModels(models.map(id => ({ id }))).map(model => model.id);
	assert.deepEqual(
		[
			ids(['nvidia/nemotron-3-ultra-550b-a55b:free', 'meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free', 'recursive/flint-v1.1:free', 'google/gemma-4-26b-a4b-it:free']),
			ids(['prime-intellect/intellect-4:free', '~recursive/flint-latest:free', 'recursive/flint-v1.1:free', 'liquid/lfm-3-1.7b:free', 'nvidia/nemotron-3.5-super-vl:free', 'google/gemma-4-31b-it:free']),
			ids(['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-26b-a4b-it:free', '~other/latest:free', 'other/model:free']),
		],
		[
			['nvidia/nemotron-3.5-super-vl:free', 'meta/muse-ember-1.1:free', 'recursive/flint-v1.1:free'],
			// The catalog of 2026-12-23: the busy models and the alias stay out.
			['nvidia/nemotron-3.5-super-vl:free', 'recursive/flint-v1.1:free'],
			['other/model:free'],
		],
	);
});
