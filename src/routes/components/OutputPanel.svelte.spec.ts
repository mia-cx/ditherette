import { beforeEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { outputSettings, sourceMeta } from '$lib/stores/app';
import OutputPanel from './OutputPanel.svelte';

beforeEach(() => {
	sourceMeta.set({ name: 'test.png', width: 1000, height: 500, type: 'image/png', updatedAt: 1 });
	outputSettings.set({
		...outputSettings.get(),
		width: 1000,
		height: 500,
		scaleFactor: 1,
		lockAspect: true,
		stretch: 1,
		crop: undefined
	});
});

async function enter(label: string, value: string) {
	const input = page.getByRole('spinbutton', { name: label, exact: true });
	await input.fill(value);
	await userEvent.keyboard('{Enter}');
}

it('upscales from scale and dimension inputs while keeping the slider in its original range', async () => {
	await render(OutputPanel, { hasImage: true });
	await enter('Scale', '2');
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(2000);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(1000);
	const slider = page.getByRole('slider');
	await expect.element(slider).toHaveAttribute('aria-valuemin', '0.05');
	await expect.element(slider).toHaveAttribute('aria-valuemax', '1');
	await expect.element(slider).toHaveAttribute('aria-valuenow', '1');
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(2);
	await enter('Width', '3000');
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(3);
	await enter('Height', '2000');
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(4000);
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(4);
});

it('keeps a large upscale when it mounts before the source has loaded', async () => {
	// After a reload the saved output arrives before the 34×13 source does.
	sourceMeta.set(undefined);
	outputSettings.set({ ...outputSettings.get(), width: 9251, height: 3537, scaleFactor: 272 });
	await render(OutputPanel, { hasImage: true });
	sourceMeta.set({ name: 'tiny.png', width: 34, height: 13, type: 'image/png', updatedAt: 2 });
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(272);
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(9248);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(3536);
});

it('moves the scale slider without measuring the page for each of its steps', async () => {
	await render(OutputPanel, { hasImage: true });
	const slider = page.getByRole('slider');
	await expect.element(slider).toHaveAttribute('aria-valuenow', '1');
	const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
	let reads = 0;
	Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
		configurable: true,
		get() {
			reads++;
			return offsetWidth.get!.call(this);
		}
	});
	try {
		outputSettings.set({ ...outputSettings.get(), width: 500, height: 250, scaleFactor: 0.5 });
		await expect.element(slider).toHaveAttribute('aria-valuenow', '0.5');
	} finally {
		Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
	}
	// The thumb and track, not one measurement per 0.0001 step.
	expect(reads).toBeLessThan(100);
});

it('keeps tiny positive scales and lets the slider resume controlling the scale', async () => {
	await render(OutputPanel, { hasImage: true });
	await enter('Scale', '0.000001');
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(0.000001);
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(1);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(1);
	await expect.element(page.getByRole('slider')).toHaveAttribute('aria-valuenow', '0.05');
	(page.getByRole('slider').element() as HTMLElement).focus();
	await userEvent.keyboard('{End}');
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(1);
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(1000);
});

it('restores the current scale after zero, negative, or empty input', async () => {
	await render(OutputPanel, { hasImage: true });
	await enter('Scale', '2');
	for (const value of ['0', '-1', '']) {
		await enter('Scale', value);
		await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(2);
	}
	expect(outputSettings.get().scaleFactor).toBe(2);
});

it('caps huge scales at the pixel budget and fits wide crops within the side limit', async () => {
	await render(OutputPanel, { hasImage: true });
	await enter('Scale', '1e308');
	await expect.poll(() => outputSettings.get().width).toBe(11584);
	expect(outputSettings.get().height).toBe(5792);
	expect(outputSettings.get().scaleFactor).toBeCloseTo(11.5852375);
	outputSettings.set({
		...outputSettings.get(),
		crop: { x: 0, y: 0, width: 1000, height: 100 }
	});
	await enter('Scale', '1e308');
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(16384);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(1638);
	await expect.element(page.getByLabelText('Scale', { exact: true })).toHaveValue(16.384);
});

it('stretches each side alone while unlocked, and returns to the source proportions when locked', async () => {
	await render(OutputPanel, { hasImage: true });
	const width = page.getByLabelText('Width', { exact: true });
	const height = page.getByLabelText('Height', { exact: true });
	const lock = page.getByRole('button', { name: 'Lock aspect ratio' });
	await expect.element(lock).toHaveAttribute('aria-pressed', 'true');
	await lock.click();
	await enter('Width', '300');
	await expect.element(width).toHaveValue(300);
	await expect.element(height).toHaveValue(500);
	await enter('Height', '400');
	await expect.element(width).toHaveValue(300);
	await expect.element(height).toHaveValue(400);
	// Scaling keeps the stretch.
	await enter('Scale', '0.4');
	await expect.element(width).toHaveValue(150);
	await expect.element(height).toHaveValue(200);
	await lock.click();
	await expect.element(width).toHaveValue(400);
	await expect.element(height).toHaveValue(200);
	expect(outputSettings.get()).toMatchObject({ width: 400, height: 200, lockAspect: true });
});

it('limits an unlocked side without moving the other', async () => {
	await render(OutputPanel, { hasImage: true });
	await page.getByRole('button', { name: 'Lock aspect ratio' }).click();
	await enter('Width', '99999');
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(16384);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(500);
	await enter('Height', '99999');
	await expect.element(page.getByLabelText('Width', { exact: true })).toHaveValue(16384);
	await expect.element(page.getByLabelText('Height', { exact: true })).toHaveValue(4096);
});
