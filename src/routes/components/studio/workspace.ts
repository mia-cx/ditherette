import { atom } from 'nanostores';
import { persistentAtom } from '@nanostores/persistent';
import type { DockviewApi, SerializedDockview } from 'dockview-core';
import { centredFloating, clearCollapsed, collapseRevision } from '$lib/components/dock/dock';
import { effectLayers, type EffectLayer } from '$lib/stores/effects';

/** The studio's fixed windows, in Windows-menu order. Their ids double as component names. */
export const WINDOWS = [
	{ id: 'preview', title: 'Preview' },
	{ id: 'effects', title: 'Effects' },
	{ id: 'dimensions', title: 'Dimensions' },
	{ id: 'dither', title: 'Dither' },
	{ id: 'color-space', title: 'Colour space' },
	{ id: 'palette', title: 'Palette' },
	{ id: 'scopes', title: 'Scopes' },
	{ id: 'batch', title: 'Batch' }
] as const;
export type WindowId = (typeof WINDOWS)[number]['id'];

/** Every effect instance gets its own window, rendered by this component. */
export const EFFECT_COMPONENT = 'effect';
const EFFECT_PREFIX = 'effect:';
const effectWindowId = (layerId: string) => `${EFFECT_PREFIX}${layerId}`;
const PERSIST_DELAY_MS = 250;
/** Side columns take a share of the dock, within these bounds, so the preview keeps the rest. */
const EFFECTS_WIDTH = { share: 0.2, min: 240, max: 300 };
const STAGES_WIDTH = { share: 0.28, min: 300, max: 400 };
const columnWidth = (api: DockviewApi, { share, min, max }: typeof EFFECTS_WIDTH) =>
	Math.round(Math.min(max, Math.max(min, api.width * share)));

export const studioApi = atom<DockviewApi | undefined>();
/** Ids of the windows currently open, for the Windows menu. */
export const openWindows = atom<ReadonlySet<string>>(new Set());

export const studioLayout = persistentAtom<SerializedDockview | null>(
	'ditherette:studio-layout',
	null,
	{
		encode: JSON.stringify,
		decode: (encoded) => {
			try {
				return JSON.parse(encoded) as SerializedDockview;
			} catch {
				return null;
			}
		}
	}
);

function windowOptions(id: WindowId) {
	const { title } = WINDOWS.find((window) => window.id === id)!;
	return { id, component: id, title };
}

/** Preview in the middle, processing stages tabbed on the left, effects on the right. */
function defaultLayout(api: DockviewApi) {
	clearCollapsed();
	api.clear();
	api.addPanel(windowOptions('preview'));
	api.addPanel({
		...windowOptions('dimensions'),
		position: { referencePanel: 'preview', direction: 'left' },
		initialWidth: columnWidth(api, STAGES_WIDTH)
	});
	api.addPanel({
		...windowOptions('dither'),
		position: { referencePanel: 'dimensions', direction: 'within' },
		inactive: true
	});
	api.addPanel({
		...windowOptions('palette'),
		position: { referencePanel: 'dimensions', direction: 'below' }
	});
	api.addPanel({
		...windowOptions('color-space'),
		position: { referencePanel: 'palette', direction: 'within' },
		inactive: true
	});
	api.addPanel({
		...windowOptions('effects'),
		position: { referencePanel: 'preview', direction: 'right' },
		initialWidth: columnWidth(api, EFFECTS_WIDTH)
	});
	// Initial widths are ignored while the dock is still empty, so size the side columns last.
	api.getPanel('dimensions')?.group.api.setSize({ width: columnWidth(api, STAGES_WIDTH) });
	api.getPanel('effects')?.group.api.setSize({ width: columnWidth(api, EFFECTS_WIDTH) });
}

/** Restore the saved layout, or dock the default one when there is none or it no longer loads. */
export function startStudio(api: DockviewApi) {
	const saved = studioLayout.get();
	try {
		if (!saved) throw new Error('No saved layout.');
		api.fromJSON(saved);
		// Saved layouts keep the titles they were saved with; take the current ones.
		for (const { id, title } of WINDOWS) api.getPanel(id)?.api.setTitle(title);
	} catch {
		defaultLayout(api);
		// Replace a missing or unloadable layout now, so the next mount does not retry it.
		studioLayout.set(api.toJSON());
	}
	const syncOpen = () => openWindows.set(new Set(api.panels.map((panel) => panel.id)));
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Snapshot on every change and write it later, so teardown can still save the latest one.
	let pending: SerializedDockview | undefined;
	const save = () => {
		clearTimeout(timer);
		if (pending) studioLayout.set(pending);
		pending = undefined;
	};
	const snapshot = () => {
		pending = api.toJSON();
		clearTimeout(timer);
		timer = setTimeout(save, PERSIST_DELAY_MS);
	};
	const listeners = [
		api.onDidAddPanel(syncOpen),
		api.onDidRemovePanel(syncOpen),
		api.onDidLayoutChange(snapshot),
		{ dispose: collapseRevision.listen(snapshot) }
	];
	syncOpen();
	studioApi.set(api);
	return () => {
		save();
		for (const listener of listeners) listener.dispose();
		studioApi.set(undefined);
	};
}

export function resetLayout() {
	const api = studioApi.get();
	if (api) defaultLayout(api);
}

/** Bring a window forward, opening it where the default layout puts it if it is closed. */
export function showWindow(id: WindowId) {
	const open = studioApi.get()?.getPanel(id);
	if (open) open.api.setActive();
	else toggleWindow(id);
}

/**
 * Where a window opens: tabbed with another, or, for Batch, in its own column beside the preview,
 * since browsing images means watching the preview change.
 */
function openPosition(api: DockviewApi, id: WindowId) {
	if (id === 'batch') {
		const effects = api.getPanel('effects');
		if (effects) return { position: { referencePanel: effects, direction: 'below' as const } };
		const preview = api.getPanel('preview');
		if (preview)
			return {
				position: { referencePanel: preview, direction: 'right' as const },
				initialWidth: columnWidth(api, EFFECTS_WIDTH)
			};
	}
	const anchor = api.panels.find((panel) => !panel.id.startsWith(EFFECT_PREFIX));
	return anchor ? { position: { referencePanel: anchor, direction: 'within' as const } } : {};
}

/** Open a closed window where the default layout puts it, or close an open one. */
export function toggleWindow(id: WindowId) {
	const api = studioApi.get();
	if (!api) return;
	const open = api.getPanel(id);
	if (open) return api.removePanel(open);
	api.addPanel({ ...windowOptions(id), ...openPosition(api, id) });
}

/** Show a layer's window, as a tab of an open effect window, or floating in the middle of the dock. */
export function openEffectWindow(layerId: string) {
	const api = studioApi.get();
	const layer = effectLayers.get().find((candidate) => candidate.id === layerId);
	if (!api || !layer) return;
	const id = effectWindowId(layer.id);
	const existing = api.getPanel(id);
	if (existing) return existing.api.setActive();
	const sibling = api.panels.find((panel) => panel.id.startsWith(EFFECT_PREFIX));
	api.addPanel({
		id,
		component: EFFECT_COMPONENT,
		title: layer.name,
		params: { layerId: layer.id },
		...(sibling
			? { position: { referencePanel: sibling, direction: 'within' } }
			: { floating: centredFloating(api) })
	});
}

/** Keep effect window titles on their layer names, and close windows whose layer is gone. */
export function syncEffectWindows(api: DockviewApi, layers: readonly EffectLayer[]) {
	const names = new Map(layers.map((layer) => [effectWindowId(layer.id), layer.name]));
	for (const panel of api.panels.filter((candidate) => candidate.id.startsWith(EFFECT_PREFIX))) {
		const name = names.get(panel.id);
		if (name === undefined) api.removePanel(panel);
		else if (panel.title !== name) panel.api.setTitle(name);
	}
}
