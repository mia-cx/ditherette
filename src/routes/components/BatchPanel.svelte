<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import {
		batch,
		batchExport,
		batchFiles,
		anchorSelected,
		canvasOrigin,
		closeBatch,
		exportBatch,
		hasOwnScale,
		leaveGroup,
		loadPositions,
		selectBatchItem,
		selectedBatchItem,
		setOwnSettings,
		viewGroup,
		viewedGroup,
		type BatchItem
	} from '$lib/stores/batch';
	import { tileCoords } from '$lib/placement';
	import DownloadIcon from 'phosphor-svelte/lib/DownloadSimple';
	import SquaresFourIcon from 'phosphor-svelte/lib/SquaresFour';
	import XIcon from 'phosphor-svelte/lib/X';

	let exporting = $state<AbortController>();
	let message = $state<string>();
	let positionsInput = $state<HTMLInputElement>();
	let wplaceInput = $state<HTMLInputElement>();

	/** One thumbnail URL per file, released when the files change. */
	const thumbnails = $derived(
		new Map([...$batchFiles].map(([id, blob]) => [id, URL.createObjectURL(blob)]))
	);
	$effect(() => {
		const urls = thumbnails;
		return () => {
			for (const url of urls.values()) URL.revokeObjectURL(url);
		};
	});

	const ownCount = $derived($batch?.items.filter((item) => item.overrides).length ?? 0);

	async function exportAll() {
		const controller = new AbortController();
		exporting = controller;
		message = undefined;
		try {
			const { failed, unplaced } = await exportBatch(controller.signal);
			message =
				[
					failed.length && `Couldn't export ${failed.join(', ')}.`,
					unplaced.length &&
						`No .wplace for ${unplaced.join(', ')}: a different size or position off the map.`
				]
					.filter(Boolean)
					.join(' ') || undefined;
		} catch (error) {
			if (!controller.signal.aborted)
				message = error instanceof Error ? error.message : 'Export failed.';
		} finally {
			exporting = undefined;
		}
	}

	const placedCount = $derived($batch?.items.filter((item) => item.position).length ?? 0);
	const selectedOrigin = $derived(
		$batch && $selectedBatchItem ? canvasOrigin($selectedBatchItem, $batch) : undefined
	);

	/** Read the JSON file chosen in `event`'s input, then reset the input for the next pick. */
	async function readJson(event: Event, use: (value: unknown) => void) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		message = undefined;
		try {
			use(JSON.parse(await file.text()));
		} catch (error) {
			if (error instanceof SyntaxError) message = `${file.name} isn't JSON.`;
			else message = error instanceof Error ? error.message : `Couldn't read ${file.name}.`;
		}
	}

	/** Images by position group, in folder order, with images that have no position last. */
	const groups = $derived.by(() => {
		const items = $batch?.items ?? [];
		const names = [...new Set(items.map((item) => item.position?.group))].sort(
			(left, right) => Number(left === undefined) - Number(right === undefined)
		);
		return names.map(
			(group) => [group, items.filter((item) => item.position?.group === group)] as const
		);
	});

	function select(id: string) {
		message = undefined;
		leaveGroup({ handOver: true });
		void selectBatchItem(id).catch((error: unknown) => {
			message = error instanceof Error ? error.message : 'Could not open that image.';
		});
	}
</script>

{#if $batch}
	<div class="flex h-full min-h-0 flex-col">
		<div class="grid gap-3 border-b border-border p-3">
			<div class="flex items-center gap-2">
				<div class="grid min-w-0 flex-1">
					<span class="truncate text-sm font-medium">{$batch.name}</span>
					<span class="text-xs text-muted-foreground">
						{$batch.items.length} images{ownCount ? ` · ${ownCount} with own settings` : ''}
					</span>
				</div>
				<Button
					size="icon"
					variant="ghost"
					aria-label="Close folder"
					disabled={Boolean(exporting)}
					onclick={() => void closeBatch()}
				>
					<XIcon />
				</Button>
			</div>

			{#if $selectedBatchItem}
				<div class="flex items-center justify-between gap-3">
					<Label for="batch-own-settings" class="grid gap-0.5 text-left">
						<span>Own settings</span>
						<span class="text-xs font-normal text-muted-foreground">
							{$selectedBatchItem.overrides
								? 'Edits change only this image.'
								: 'Edits change every image that follows the defaults.'}
						</span>
					</Label>
					<Switch
						id="batch-own-settings"
						checked={Boolean($selectedBatchItem.overrides)}
						disabled={Boolean(exporting)}
						onCheckedChange={setOwnSettings}
					/>
				</div>
			{/if}

			<div class="grid gap-2">
				<div class="flex gap-2">
					<Button
						size="sm"
						variant="outline"
						class="flex-1"
						disabled={Boolean(exporting)}
						onclick={() => positionsInput?.click()}>Load positions…</Button
					>
					<Button
						size="sm"
						variant="outline"
						class="flex-1"
						disabled={Boolean(exporting) || !$selectedBatchItem?.position}
						onclick={() => wplaceInput?.click()}>Place from .wplace…</Button
					>
				</div>
				<p class="text-xs text-muted-foreground">
					{#if !placedCount}
						Load positions to export each image as a .wplace template.
					{:else if !$selectedBatchItem?.position}
						{placedCount} of {$batch.items.length} images have positions. This one doesn't.
					{:else if hasOwnScale($selectedBatchItem, $batch)}
						This image has its own scale, so it won't line up with its group or get a .wplace
						template.
					{:else if selectedOrigin}
						This image starts at <span class="font-mono">{tileCoords(selectedOrigin)}</span>.
					{:else}
						Place this image on Wplace, export it as .wplace, and load it here to place every image
						in {$selectedBatchItem.position.group || 'the batch'}.
					{/if}
				</p>
				<input
					bind:this={positionsInput}
					class="sr-only"
					type="file"
					accept=".json,application/json"
					onchange={(event) =>
						readJson(event, (value) => {
							const { placed, ambiguous } = loadPositions(value);
							if (ambiguous)
								message =
									"Ditherette can't tell which folder in the positions file some of these images belong to. Open the folder above this one to place them.";
							else if (!placed)
								message = `None of those positions match paths like ${$batch?.items[0]?.path}.`;
							else message = undefined;
						})}
				/>
				<input
					bind:this={wplaceInput}
					class="sr-only"
					type="file"
					accept=".wplace,.json"
					onchange={(event) => readJson(event, anchorSelected)}
				/>
			</div>

			{#if exporting && $batchExport}
				<div class="flex items-center gap-2">
					<span class="flex-1 text-xs text-muted-foreground tabular-nums">
						Exporting {Math.min($batchExport.done + 1, $batchExport.total)} of {$batchExport.total}…
					</span>
					<Button size="sm" variant="outline" onclick={() => exporting?.abort()}>Cancel</Button>
				</div>
			{:else}
				<Button size="sm" onclick={exportAll}>
					<DownloadIcon weight="bold" />
					Download all as ZIP
				</Button>
			{/if}

			{#if message}
				<p class="text-xs text-destructive">{message}</p>
			{/if}
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto py-1">
			{#if groups.length === 1 && groups[0]![0] === undefined}
				{@render list($batch.items, 'Images')}
			{:else}
				<!-- An unnamed group is '' and images without a position are undefined, so key by both. -->
				{#each groups as [group, items] (group === undefined ? 'none' : `group:${group}`)}
					{#if group === undefined}
						<p class="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
							No position · {items.length}
						</p>
					{:else}
						{@const viewed = $viewedGroup === group}
						<button
							type="button"
							class="flex w-full items-center gap-2 px-3 pt-2 pb-1 text-left text-xs font-medium hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 {viewed
								? 'text-foreground'
								: 'text-muted-foreground'}"
							aria-current={viewed ? 'true' : undefined}
							aria-label="Show {group || 'positioned images'} together"
							disabled={Boolean(exporting)}
							onclick={() => void viewGroup(group)}
						>
							<SquaresFourIcon weight={viewed ? 'fill' : 'bold'} class="size-3.5 shrink-0" />
							<span class="min-w-0 flex-1 truncate">{group || 'Positioned images'}</span>
							<span class="tabular-nums">{items.length}</span>
						</button>
					{/if}
					{@render list(items, group ?? 'No position')}
				{/each}
			{/if}
		</div>
	</div>
{:else}
	<p class="p-4 text-sm text-muted-foreground">
		Open a folder to process every image in it with shared settings.
	</p>
{/if}

{#snippet list(items: BatchItem[], label: string)}
	<ul aria-label={label}>
		{#each items as item (item.id)}
			{@const selected = item.id === $batch?.selected && $viewedGroup === undefined}
			<li>
				<button
					type="button"
					class="flex w-full items-center gap-2 px-3 py-1 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-60 {selected
						? 'bg-muted font-medium'
						: ''}"
					aria-current={selected ? 'true' : undefined}
					disabled={Boolean(exporting)}
					onclick={() => select(item.id)}
				>
					<img
						src={thumbnails.get(item.id)}
						alt=""
						loading="lazy"
						class="size-8 shrink-0 bg-muted object-contain [image-rendering:pixelated]"
					/>
					<span class="min-w-0 flex-1 truncate">{item.path.split('/').at(-1)}</span>
					{#if item.overrides}
						<span class="text-xs text-muted-foreground">Own</span>
					{/if}
				</button>
			</li>
		{/each}
	</ul>
{/snippet}
