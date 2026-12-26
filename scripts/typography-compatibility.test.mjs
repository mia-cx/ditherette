import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { captureTypography } from './typography-compatibility.mjs';

// Captured from parser 6 before the scoped upgrade. Do not refresh to hide a CSS or selector migration.
const baseline = JSON.parse(
	readFileSync(new URL('./fixtures/typography-compatibility.json', import.meta.url), 'utf8')
);
const report = await captureTypography();
const digest = (value) => createHash('sha256').update(value).digest('hex');

test('Typography resolves the patched parser through its own dependency path', () => {
	assert.equal(report.versions.parser, '7.1.6');
});

test('all default and extended selectors retain their pseudo lifting and round-trip output', () => {
	assert.equal(report.parsed.length, baseline.selectors);
	assert.equal(
		digest(
			JSON.stringify(
				report.parsed.map(({ selector, trailingPseudos, roundTrip }) => ({
					selector,
					trailingPseudos,
					roundTrip
				}))
			)
		),
		baseline.api
	);
});

test('selector AST values, nesting, escaping and spacing match parser 6', () => {
	assert.equal(
		digest(JSON.stringify(report.parsed.map(({ selector, ast }) => ({ selector, ast })))),
		baseline.ast
	);
});

test('Tailwind 4 prose and custom-class CSS keep each pseudo-element outside :where()', () => {
	// A pseudo-element inside :where() is invalid, so the browser would drop these rules.
	const nested = `${':not('.repeat(32)}a${')'.repeat(32)}`;
	for (const { className, css } of report.cases) {
		const rules = css.matchAll(
			/:where\((.*)\):not\(:where\(\[class~="not-.*\*\)\)(\S*) \{\n\s*color: red;/g
		);
		assert.deepEqual(
			Array.from(rules, ([, selector, pseudo]) => [selector, pseudo]),
			[
				['ol li, ul li', '::before'],
				['ol li, ul li', '::marker::before'],
				// Different trailing pseudo-elements cannot share one suffix, so they stay in place.
				['ol li::before, ul li::after', ''],
				['ol li::scroll-thumb, ul li::scroll-track', '::before'],
				['ol li::before::scroll-thumb, ul li::before::scroll-track', ''],
				[`.${className} > :is(ol, ul) > li:nth-child(2n + 1)`, '::marker'],
				[':is(a:has( > img:not([hidden])), blockquote:not(.quiet))', '::before'],
				[String.raw`.hover\:underline:hover, .escaped\,name`, '::before'],
				[String.raw`.\31 st, .caf\e9`, '::after'],
				['[data-note="a,b"], [data-note="c:d"]', '::before'],
				['svg|a[href^="https://"]:not([rel~="external"])', '::after'],
				['li/* annotation */', '::marker'],
				[nested, '::before']
			],
			className
		);
	}
});

test('Typography rejects excessive selector nesting through the patched parser guard', () => {
	const require = createRequire(import.meta.url);
	const { commonTrailingPseudos } = require('@tailwindcss/typography/src/utils.js');
	assert.throws(
		() => commonTrailingPseudos(`${':not('.repeat(300)}a${')'.repeat(300)}`),
		/nesting depth exceeds the maximum/
	);
});
