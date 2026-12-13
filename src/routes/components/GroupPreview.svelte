<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { drawProcessedImage } from '$lib/processing/render';
	import type { ProcessedImage } from '$lib/processing/types';
	import { previewSettings, updatePreviewSettings, type PreviewMode } from '$lib/stores/app';
	import {
		batch,
		batchFiles,
		batchOutputs,
		groupRender,
		leaveGroup,
		selectBatchItem,
		stopGroupRender,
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
	let revealDrag: number | undefined;

	const items = $derived(
		$batch?.items.filter((item) => item.position && item.position.group === $viewedGroup) ?? []
	);
	const sourceUrls = $derived(
		new Map(
			items.flatMap((item) => {
				const blob = $batchFiles.get(item.id);
				return blob ? [[item.id, URL.createObjectURL(blob)] as const] : [];
			})
		)
	);
	$effect(() => {
		const urls = sourceUrls;
		return () => {
			for (const url of urls.values()) URL.revokeObjectURL(url);
		};
	});

	/** Each room's rectangle in its group's source pixels: its position, moved by its crop. */
	const rooms = $derived(
		items.flatMap((item) => {
			const position = item.position!;
			const output = $batchOutputs.get(item.id);
			const size =
				item.crop ??
				naturalSizes[item.id] ??
				(output && {
					width: output.width / ($batch?.defaults.output.scaleFactor ?? 1),
					height: output.height / ($batch?.defaults.output.scaleFactor ?? 1)
				});
			return [
				{
					item,
					output,
					x: position.x + (item.crop?.x ?? 0),
					y: position.y + (item.crop?.y ?? 0),
					width: size?.width,
					height: size?.height
				}
			];
		})
	);
	const bounds = $derived.by(() => {
		const sized = rooms.filter((room) => room.width && room.height);
		if (!sized.length) return undefined;
		const left = Math.min(...sized.map((room) => room.x));
		const top = Math.min(...sized.map((room) => room.y));
		return {
			left,
			top,
			width: Math.max(...sized.map((room) => room.x + room.width!)) - left,
			height: Math.max(...sized.map((room) => room.y + room.height!)) - top
		};
	});
	const rendered = $derived(rooms.filter((room) => room.output).length);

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
		zoom = clampZoom(Math.min(width / bounds.width, height / bounds.height) * 0.95);
		panX = (width - bounds.width * zoom) / 2;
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

	function onPointerDown(event: PointerEvent) {
		if (event.button !== 0) return;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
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
		if (!drag || drag.pointerId !== event.pointerId) return;
		const dx = event.clientX - drag.x;
		const dy = event.clientY - drag.y;
		if (Math.hypot(dx, dy) > DRAG_THRESHOLD) drag.moved = true;
		panX = drag.panX + dx;
		panY = drag.panY + dy;
	}

	/** A click without a drag opens the room under the pointer. */
	function onPointerUp(event: PointerEvent) {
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

	function openRoom(id: string) {
		leaveGroup();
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
		const draw = (next: ProcessedImage) => {
			canvas.width = next.width;
			canvas.height = next.height;
			drawProcessedImage(canvas.getContext('2d')!, next);
		};
		draw(image);
		return { update: draw };
	}

	function measure(item: BatchItem, event: Event) {
		if (item.crop) return;
		const image = event.currentTarget as HTMLImageElement;
		naturalSizes = {
			...naturalSizes,
			[item.id]: { width: image.naturalWidth, height: image.naturalHeight }
		};
	}

	const stageStyle = $derived(
		`transform: translate(${panX}px, ${panY}px) scale(${zoom}); transform-origin: 0 0;`
	);
	const roomStyle = (room: (typeof rooms)[number]) =>
		bounds && room.width && room.height
			? `left: ${room.x - bounds.left}px; top: ${room.y - bounds.top}px; width: ${room.width}px; height: ${room.height}px;`
			: 'display: none;';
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
						onpointercancel={() => (drag = undefined)}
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
				onpointercancel={() => (drag = undefined)}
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
				onclick={leaveGroup}
			>
				<XIcon weight="bold" />
			</Button>
			<span class="truncate text-xs font-medium">{groupLabel}</span>
			{#if $groupRender}
				<Badge variant="secondary" class="tabular-nums">
					Rendering {$groupRender.done + 1} of {$groupRender.total}
				</Badge>
				<Button size="xs" variant="ghost" onclick={() => stopGroupRender()}>Stop</Button>
			{:else}
				<span class="hidden text-xs text-muted-foreground tabular-nums @md:inline"
					>{rendered} of {rooms.length} rendered</span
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
			<Button size="xs" variant="ghost" aria-label="Fit to window" onclick={fit}>
				<ArrowsOutIcon weight="bold" />
				Fit
			</Button>
		</div>
	</div>
</figure>

{#snippet sourceStage()}
	<div class="pointer-events-none absolute top-0 left-0" style={stageStyle}>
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
	{@render hitLayer()}
{/snippet}

{#snippet outputStage()}
	<div class="pointer-events-none absolute top-0 left-0" style={stageStyle}>
		{#each rooms as room (room.item.id)}
			<div class="absolute" style={roomStyle(room)} title={room.item.path}>
				{#if room.output}
					<canvas use:paint={room.output} class="size-full [image-rendering:pixelated]"></canvas>
				{:else}
					<div class="size-full border border-dashed border-muted-foreground/40"></div>
				{/if}
			</div>
		{/each}
	</div>
	{@render hitLayer()}
{/snippet}

{#snippet hitLayer()}
	<div class="absolute top-0 left-0" style={stageStyle}>
		{#each rooms as room (room.item.id)}
			<div class="absolute" style={roomStyle(room)} data-room={room.item.id}></div>
		{/each}
	</div>
{/snippet}
