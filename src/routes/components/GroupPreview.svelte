<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { drawProcessedImage } from '$lib/processing/render';
	import type { ProcessedImage } from '$lib/processing/types';
	import { previewSettings, updatePreviewSettings, type PreviewMode } from '$lib/stores/app';
	import {
		batch,
		batchExport,
		batchFiles,
		batchOutputs,
		groupRender,
		groupScale,
		leaveGroup,
		selectBatchItem,
		staleOutputs,
		stopGroupRender,
		viewGroup,
		viewedGroup,
		type BatchItem
	} from '$lib/stores/batch';
	import ArrowsOutIcon from 'phosphor-svelte/lib/ArrowsOut';
	import XIcon from 'phosphor-svelte/lib/X';
	import RevealIcon from './RevealIcon.svelte';
	import SideBySideIcon from './SideBySideIcon.svelte';

	type Props = { minHeightClass?: string };
	let { minHeightClass = 'min-h-[320px] md:min-h-[420px]' }: Props = $props();

	const MIN_ZOOM = 1 / 512;
	const MAX_ZOOM = 64;
	/** Pointer travel, in CSS pixels, that turns a click into a drag. */
	const DRAG_THRESHOLD = 4;

	const mode = $derived<PreviewMode>($previewSettings.mode ?? 'side-by-side');
	let revealValue = $state(50);
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let fitted = $state<string>();
	let pane = $state<HTMLElement>();
	/** Natural sizes of uncropped sources, known once each loads. */
	let naturalSizes = $state<Record<string, { width: number; height: number }>>({});
	let drag:
		| { pointerId: number; x: number; y: number; panX: number; panY: number; moved: boolean }
		| undefined;
	/** Touches on the stage, for pinch zoom. */
	let touches: Record<number, { x: number; y: number }> = {};
	let pinch: { distance: number; zoom: number } | undefined;
	let revealDrag: number | undefined;

	const items = $derived(
		$batch?.items.filter((item) => item.position && item.position.group === $viewedGroup) ?? []
	);
	// Exports and renders change the selection on every image. Keyed by the group's ids as a string,
	// the source URLs survive those changes, so the stage doesn't decode every source again.
	const itemIds = $derived(items.map((item) => item.id).join('\n'));
	const sourceUrls = $derived(
		new Map(
			itemIds.split('\n').flatMap((id) => {
				const blob = $batchFiles.get(id);
				return blob ? [[id, URL.createObjectURL(blob)] as const] : [];
			})
		)
	);
	$effect(() => {
		const urls = sourceUrls;
		return () => {
			for (const url of urls.values()) URL.revokeObjectURL(url);
		};
	});

	/**
	 * Each room in its group's source pixels: its position, moved by its crop. The output takes the
	 * size it renders at on the group's grid, so an image with its own scale shows its real gap or overlap.
	 */
	const rooms = $derived(
		items.map((item) => {
			const position = item.position!;
			const output = $batchOutputs.get(item.id);
			const scale = $batch ? groupScale($batch) : { x: 1, y: 1 };
			const outputSize = output && {
				width: output.width / scale.x,
				height: output.height / scale.y
			};
			const size = item.crop ?? naturalSizes[item.id] ?? outputSize;
			return {
				item,
				output,
				stale: $staleOutputs.has(item.id),
				x: position.x + (item.crop?.x ?? 0),
				y: position.y + (item.crop?.y ?? 0),
				width: size?.width,
				height: size?.height,
				outputWidth: outputSize?.width,
				outputHeight: outputSize?.height
			};
		})
	);
	/** Everything either side draws: source rectangles and output rectangles, which differ when an image has its own scale. */
	const bounds = $derived.by(() => {
		const sized = rooms.filter((room) => room.width && room.height);
		if (!sized.length) return undefined;
		const right = (room: (typeof sized)[number]) =>
			room.x + Math.max(room.width!, room.outputWidth ?? 0);
		const bottom = (room: (typeof sized)[number]) =>
			room.y + Math.max(room.height!, room.outputHeight ?? 0);
		const left = Math.min(...sized.map((room) => room.x));
		const top = Math.min(...sized.map((room) => room.y));
		return {
			left,
			top,
			width: Math.max(...sized.map(right)) - left,
			height: Math.max(...sized.map(bottom)) - top
		};
	});
	/** The group's stretch, which rooms leave out because they measure in source pixels. */
	const stretch = $derived($batch?.defaults.output.stretch ?? 1);
	const outdated = $derived(rooms.filter((room) => !room.output || room.stale).length);

	// Fit each group once its rooms are measured; after that the view stays where the user puts it.
	$effect(() => {
		if (!bounds || !pane || fitted === $viewedGroup) return;
		if (rooms.some((room) => !room.width)) return;
		fit();
		fitted = $viewedGroup;
	});

	function paneSize() {
		if (!pane) return { width: 1, height: 1 };
		// Side by side splits the frame into two equal panes.
		const width = mode === 'side-by-side' ? pane.clientWidth / 2 : pane.clientWidth;
		return { width: Math.max(1, width), height: Math.max(1, pane.clientHeight) };
	}

	function fit() {
		if (!bounds) return;
		const { width, height } = paneSize();
		const shownWidth = bounds.width * Math.max(1, stretch);
		zoom = clampZoom(Math.min(width / shownWidth, height / bounds.height) * 0.95);
		panX = (width - shownWidth * zoom) / 2;
		panY = (height - bounds.height * zoom) / 2;
	}

	function clampZoom(value: number) {
		return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
	}

	function zoomAround(next: number, x: number, y: number) {
		const scale = clampZoom(next) / zoom;
		panX = x - (x - panX) * scale;
		panY = y - (y - panY) * scale;
		zoom = clampZoom(next);
	}

	function onWheel(event: WheelEvent, target: HTMLElement) {
		event.preventDefault();
		const rect = target.getBoundingClientRect();
		zoomAround(
			zoom * Math.exp(-event.deltaY * 0.0015),
			event.clientX - rect.left,
			event.clientY - rect.top
		);
	}

	function zoomBy(factor: number) {
		const { width, height } = paneSize();
		zoomAround(zoom * factor, width / 2, height / 2);
	}

	const touchPair = () => Object.values(touches).slice(0, 2);

	function onPointerDown(event: PointerEvent) {
		if (event.button !== 0) return;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		touches = { ...touches, [event.pointerId]: { x: event.clientX, y: event.clientY } };
		const [first, second] = touchPair();
		if (first && second) {
			// A second finger turns the gesture into a pinch, never a click.
			pinch = { distance: Math.hypot(second.x - first.x, second.y - first.y), zoom };
			drag = undefined;
			return;
		}
		drag = {
			pointerId: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			panX,
			panY,
			moved: false
		};
	}

	function onPointerMove(event: PointerEvent) {
		if (event.pointerId in touches)
			touches = { ...touches, [event.pointerId]: { x: event.clientX, y: event.clientY } };
		const [first, second] = touchPair();
		if (pinch && first && second) {
			const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
			const distance = Math.hypot(second.x - first.x, second.y - first.y);
			zoomAround(
				pinch.zoom * (distance / Math.max(1, pinch.distance)),
				(first.x + second.x) / 2 - rect.left,
				(first.y + second.y) / 2 - rect.top
			);
			return;
		}
		if (!drag || drag.pointerId !== event.pointerId) return;
		const dx = event.clientX - drag.x;
		const dy = event.clientY - drag.y;
		if (Math.hypot(dx, dy) > DRAG_THRESHOLD) drag.moved = true;
		panX = drag.panX + dx;
		panY = drag.panY + dy;
	}

	function release(event: PointerEvent) {
		const { [event.pointerId]: _released, ...rest } = touches;
		touches = rest;
		if (Object.keys(touches).length < 2) pinch = undefined;
	}

	/** A click without a drag opens the room under the pointer. */
	function onPointerUp(event: PointerEvent) {
		release(event);
		if (!drag || drag.pointerId !== event.pointerId) return;
		const clicked = !drag.moved;
		drag = undefined;
		if (!clicked) return;
		const room = document
			.elementsFromPoint(event.clientX, event.clientY)
			.find((element) => element instanceof HTMLElement && element.dataset.room)
			?.getAttribute('data-room');
		if (room) openRoom(room);
	}

	function onPointerCancel(event: PointerEvent) {
		release(event);
		drag = undefined;
	}

	function openRoom(id: string) {
		// An export runs every image through the editor; opening one now would change what it saves.
		if ($batchExport) return;
		leaveGroup({ handOver: true });
		void selectBatchItem(id);
	}

	function setMode(value: PreviewMode) {
		updatePreviewSettings({ mode: value });
		fitted = undefined;
	}

	function setReveal(clientX: number) {
		if (!pane) return;
		const rect = pane.getBoundingClientRect();
		revealValue = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
	}

	/** Draw a room's indexed output into its canvas at the output's own resolution. */
	function paint(canvas: HTMLCanvasElement, image: ProcessedImage) {
		let drawn: ProcessedImage | undefined;
		const draw = (next: ProcessedImage) => {
			// The room list rebuilds whenever any output or the selection changes; redraw only new outputs.
			if (next === drawn) return;
			drawn = next;
			canvas.width = next.width;
			canvas.height = next.height;
			drawProcessedImage(canvas.getContext('2d')!, next);
		};
		draw(image);
		return { update: draw };
	}

	/** Record a source's full size on load, crop or not; a source loads once, so a crop cleared later still needs it. */
	function measure(item: BatchItem, event: Event) {
		const image = event.currentTarget as HTMLImageElement;
		naturalSizes = {
			...naturalSizes,
			[item.id]: { width: image.naturalWidth, height: image.naturalHeight }
		};
	}

	/** Outputs show the group's stretch. A/B reveal stretches the sources too, so both sides line up. */
	const stageStyle = (side: 'source' | 'output') => {
		const across = side === 'output' || mode === 'ab-reveal' ? zoom * stretch : zoom;
		return `transform: translate(${panX}px, ${panY}px) scale(${across}, ${zoom}); transform-origin: 0 0;`;
	};
	const roomStyle = (room: (typeof rooms)[number], side: 'source' | 'output' = 'source') => {
		const width = side === 'output' ? (room.outputWidth ?? room.width) : room.width;
		const height = side === 'output' ? (room.outputHeight ?? room.height) : room.height;
		return bounds && width && height
			? `left: ${room.x - bounds.left}px; top: ${room.y - bounds.top}px; width: ${width}px; height: ${height}px;`
			: 'display: none;';
	};
	const zoomLabel = $derived(`${Math.round(zoom * 100)}%`);
	const groupLabel = $derived($viewedGroup || 'Positioned images');
	const checker =
		'bg-[repeating-conic-gradient(theme(colors.muted)_0%_25%,transparent_0%_50%)_50%_/_16px_16px]';
</script>

<figure
	class="relative flex w-full flex-col overflow-hidden border border-border bg-muted/40 {minHeightClass}"
	aria-label="{groupLabel}: every image at its position"
>
	<div bind:this={pane} class="relative flex flex-1 items-stretch">
		{#if mode === 'side-by-side'}
			<div class="grid flex-1 grid-cols-2 divide-x divide-border">
				{#each ['source', 'output'] as side (side)}
					<div
						role="application"
						aria-label="{side === 'source'
							? 'Source'
							: 'Output'} for {groupLabel}. Drag to pan, scroll to zoom, click an image to open it."
						class="relative cursor-grab touch-none overflow-hidden active:cursor-grabbing {checker}"
						onpointerdown={onPointerDown}
						onpointermove={onPointerMove}
						onpointerup={onPointerUp}
						onpointercancel={onPointerCancel}
						onwheel={(event) => onWheel(event, event.currentTarget)}
					>
						<span
							class="absolute top-2 left-2 z-10 bg-background/80 px-2 py-0.5 text-xs font-medium"
							>{side === 'source' ? 'Source' : 'Output'}</span
						>
						{#if side === 'source'}{@render sourceStage()}{:else}{@render outputStage()}{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div
				role="application"
				aria-label="{groupLabel}. Left side is source, right side is output. Drag the divider to compare, drag to pan, scroll to zoom, click an image to open it."
				class="relative flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing {checker}"
				onpointerdown={onPointerDown}
				onpointermove={onPointerMove}
				onpointerup={onPointerUp}
				onpointercancel={onPointerCancel}
				onwheel={(event) => onWheel(event, event.currentTarget)}
			>
				{@render outputStage()}
				<span class="absolute top-2 right-2 z-10 bg-background/80 px-2 py-0.5 text-xs font-medium"
					>Output</span
				>
				<div class="absolute inset-y-0 left-0 overflow-hidden" style="width: {revealValue}%">
					{@render sourceStage()}
					<span class="absolute top-2 left-2 z-10 bg-background/80 px-2 py-0.5 text-xs font-medium"
						>Source</span
					>
				</div>
				<div
					role="slider"
					tabindex="0"
					aria-label="A/B reveal divider"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={Math.round(revealValue)}
					class="absolute top-0 bottom-0 z-20 flex w-8 -translate-x-1/2 cursor-ew-resize items-center justify-center focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					style="left: {revealValue}%"
					onpointerdown={(event) => {
						event.stopPropagation();
						revealDrag = event.pointerId;
						event.currentTarget.setPointerCapture(event.pointerId);
					}}
					onpointermove={(event) => {
						if (revealDrag === event.pointerId) setReveal(event.clientX);
					}}
					onpointerup={() => (revealDrag = undefined)}
					onpointercancel={() => (revealDrag = undefined)}
					onkeydown={(event) => {
						const step = event.shiftKey ? 10 : 2;
						if (event.key === 'ArrowLeft') revealValue = Math.max(0, revealValue - step);
						else if (event.key === 'ArrowRight') revealValue = Math.min(100, revealValue + step);
					}}
				>
					<span class="h-full w-px bg-foreground/80" aria-hidden="true"></span>
					<span
						class="absolute top-1/2 grid size-8 -translate-y-1/2 place-items-center border border-foreground bg-background text-muted-foreground shadow-sm"
						aria-hidden="true">↔</span
					>
				</div>
			</div>
		{/if}
	</div>

	<div
		class="@container grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-border bg-background/80 px-2 py-1.5 backdrop-blur"
	>
		<div class="flex min-w-0 items-center gap-1.5">
			<Button
				size="icon-sm"
				variant="ghost"
				aria-label="Back to the selected image"
				onclick={() => leaveGroup()}
			>
				<XIcon weight="bold" />
			</Button>
			<span class="truncate text-xs font-medium">{groupLabel}</span>
			{#if $groupRender}
				<Badge variant="secondary" class="tabular-nums">
					Rendering {$groupRender.done + 1} of {$groupRender.total}
				</Badge>
				<Button size="xs" variant="ghost" onclick={() => stopGroupRender()}>Stop</Button>
			{:else if outdated && $viewedGroup !== undefined}
				<span class="hidden text-xs text-muted-foreground tabular-nums @md:inline"
					>{outdated} out of date</span
				>
				<Button
					size="xs"
					variant="ghost"
					disabled={Boolean($batchExport)}
					onclick={() => void viewGroup($viewedGroup!)}>Update</Button
				>
			{/if}
		</div>

		<div class="inline-flex h-8 items-center bg-muted p-[3px]">
			{#each [['side-by-side', 'Side-by-side preview'], ['ab-reveal', 'A/B reveal preview']] as const as [value, label] (value)}
				<button
					type="button"
					aria-label={label}
					aria-pressed={mode === value}
					class="inline-flex h-[calc(100%-1px)] w-8 items-center justify-center border border-transparent transition-colors hover:text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:outline-none {mode ===
					value
						? 'border-input bg-background text-foreground dark:bg-input/30'
						: 'text-foreground/60'}"
					onclick={() => setMode(value)}
				>
					{#if value === 'side-by-side'}<SideBySideIcon
							class="size-4 opacity-80"
						/>{:else}<RevealIcon class="size-4 opacity-80" />{/if}
				</button>
			{/each}
		</div>

		<div class="flex items-center justify-end">
			<div class="flex items-center border border-border bg-background">
				<Button size="xs" variant="ghost" aria-label="Fit to window" onclick={fit}>
					<ArrowsOutIcon weight="bold" />
					<span class="hidden @md:inline">Fit</span>
				</Button>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label="Zoom out"
					disabled={zoom <= MIN_ZOOM}
					onclick={() => zoomBy(1 / 2)}>-</Button
				>
				<span class="hidden min-w-12 text-center font-mono text-xs tabular-nums @md:inline"
					>{zoomLabel}</span
				>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label="Zoom in"
					disabled={zoom >= MAX_ZOOM}
					onclick={() => zoomBy(2)}>+</Button
				>
			</div>
		</div>
	</div>
</figure>

{#snippet sourceStage()}
	<div class="pointer-events-none absolute top-0 left-0" style={stageStyle('source')}>
		{#each rooms as room (room.item.id)}
			<div
				class="absolute overflow-hidden"
				style={roomStyle(room)}
				data-room={room.item.id}
				title={room.item.path}
			>
				<img
					src={sourceUrls.get(room.item.id)}
					alt=""
					draggable="false"
					class="absolute max-w-none select-none [image-rendering:pixelated]"
					style="left: {-(room.item.crop?.x ?? 0)}px; top: {-(room.item.crop?.y ?? 0)}px;"
					onload={(event) => measure(room.item, event)}
				/>
			</div>
		{/each}
	</div>
	<!-- Rooms take clicks through a transparent layer that matches the stage. -->
	{@render hitLayer('source')}
{/snippet}

{#snippet outputStage()}
	<div class="pointer-events-none absolute top-0 left-0" style={stageStyle('output')}>
		{#each rooms as room (room.item.id)}
			<div class="absolute" style={roomStyle(room, 'output')} title={room.item.path}>
				{#if room.output}
					<canvas
						use:paint={room.output}
						class="size-full [image-rendering:pixelated] {room.stale ? 'opacity-40' : ''}"
					></canvas>
				{:else}
					<div class="size-full border border-dashed border-muted-foreground/40"></div>
				{/if}
			</div>
		{/each}
	</div>
	{@render hitLayer('output')}
{/snippet}

{#snippet hitLayer(side: 'source' | 'output')}
	<div class="absolute top-0 left-0" style={stageStyle(side)}>
		{#each rooms as room (room.item.id)}
			<div class="absolute" style={roomStyle(room, side)} data-room={room.item.id}></div>
		{/each}
	</div>
{/snippet}
