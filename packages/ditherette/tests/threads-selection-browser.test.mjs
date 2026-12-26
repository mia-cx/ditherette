import test from 'node:test';
import { installedBrowserChecks } from './installed-browser.mjs';
import { scalarSelectionDriver } from './thread-browser-driver.mjs';

for (const isolated of [false, true])
	test(`main JS ${isolated ? 'with' : 'without'} isolation selects scalar and rejects required threads before imports`, (t) =>
		installedBrowserChecks(
			t,
			undefined,
			{ scalarSelections: 3, requiredCapabilityError: true },
			{ isolated, driver: scalarSelectionDriver }
		));
