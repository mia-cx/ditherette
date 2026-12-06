<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import {
		batch,
		batchExport,
		batchFiles,
		closeBatch,
		exportBatch,
		selectBatchItem,
		selectedBatchItem,
		setOwnSettings
	} from '$lib/stores/batch';
	import DownloadIcon from 'phosphor-svelte/lib/DownloadSimple';
	import XIcon from 'phosphor-svelte/lib/X';

	let exporting = $state<AbortController>();
	let message = $state<string>();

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
			const failed = await exportBatch(controller.signal);
			if (failed.length) message = `Couldn't export ${failed.join(', ')}.`;
		} catch (error) {
			if (!controller.signal.aborted)
				message = error instanceof Error ? error.message : 'Export failed.';
		} finally {
			exporting = undefined;
		}
	}

	function select(id: string) {
		message = undefined;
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

			{#if exporting && $batchExport}
				<div class="flex items-center gap-2">
					<span class="flex-1 text-xs text-muted-foreground tabular-nums">
						Exporting {$batchExport.done + 1} of {$batchExport.total}…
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

		<ul class="min-h-0 flex-1 overflow-y-auto py-1" aria-label="Images">
			{#each $batch.items as item (item.id)}
				{@const selected = item.id === $batch.selected}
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
	</div>
{:else}
	<p class="p-4 text-sm text-muted-foreground">
		Open a folder to process every image in it with shared settings.
	</p>
{/if}
