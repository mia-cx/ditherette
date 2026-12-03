<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import {
		DropdownMenu,
		DropdownMenuContent,
		DropdownMenuItem
	} from '$lib/components/ui/dropdown-menu';
	import { Select, SelectContent, SelectItem, SelectTrigger } from '$lib/components/ui/select';
	import { PALETTE_FORMATS, paletteFormatBlocker, type PaletteFormat } from '$lib/palette/formats';
	import type { Palette } from '$lib/processing/types';
	import { cn } from '$lib/utils';
	import PaletteSwatchStrip from './PaletteSwatchStrip.svelte';
	import CopyIcon from 'phosphor-svelte/lib/Copy';
	import DownloadIcon from 'phosphor-svelte/lib/DownloadSimple';
	import PlusIcon from 'phosphor-svelte/lib/Plus';
	import TrashIcon from 'phosphor-svelte/lib/Trash';
	import UploadIcon from 'phosphor-svelte/lib/UploadSimple';

	type Props = {
		preset: string;
		palettes: readonly Palette[];
		currentPalette: Palette;
		onNewPalette: () => void;
		onDuplicatePalette: (palette: Palette) => void;
		onDeletePalette: (palette: Palette) => void;
		onImportPalette: () => void;
		onExportPalette: (format: PaletteFormat) => void;
		hideHeading?: boolean;
	};

	let {
		preset = $bindable(),
		palettes,
		currentPalette,
		onNewPalette,
		onDuplicatePalette,
		onDeletePalette,
		onImportPalette,
		onExportPalette,
		hideHeading = false
	}: Props = $props();

	let open = $state(false);
	let exportOpen = $state(false);
	let triggerRef = $state<HTMLElement | null>(null);
	let hoveredPaletteName = $state<string | null>(null);

	function keepPaletteActionSeparate(event: Event) {
		event.stopPropagation();
	}
</script>

<div class="grid gap-1.5">
	{#if !hideHeading}
		<h2 class="text-sm font-semibold tracking-tight">Palette</h2>
	{/if}
	<Select bind:open bind:value={preset} type="single">
		<SelectTrigger
			bind:ref={triggerRef}
			id="palette-preset"
			size="auto"
			class="!w-full max-w-full items-center gap-3 p-3 text-left whitespace-normal"
		>
			<span class="grid min-w-0 flex-1 content-start gap-2 overflow-hidden text-left">
				<span class="truncate text-sm font-medium text-foreground">{currentPalette.name}</span>
				<PaletteSwatchStrip colors={currentPalette.colors} />
			</span>
		</SelectTrigger>
		<SelectContent
			viewportFlex
			class="max-h-[min(32rem,var(--bits-select-content-available-height))] w-(--bits-select-anchor-width) max-w-(--bits-select-anchor-width) overflow-hidden p-0"
		>
			<div class="min-h-0 overflow-y-auto py-1">
				{#each palettes as palette (palette.name)}
					<div
						role="presentation"
						onpointerenter={() => (hoveredPaletteName = palette.name)}
						onpointerleave={() => (hoveredPaletteName = null)}
						class={cn(
							'grid grid-cols-[minmax(0,1fr)_auto] items-stretch hover:bg-accent hover:text-accent-foreground [&:hover_[data-slot=select-item]]:bg-accent [&:hover_[data-slot=select-item]]:text-accent-foreground',
							hoveredPaletteName === null &&
								'[&:has([data-highlighted])]:bg-accent [&:has([data-highlighted])]:text-accent-foreground',
							hoveredPaletteName === palette.name && 'bg-accent text-accent-foreground'
						)}
					>
						<SelectItem
							value={palette.name}
							label={palette.name}
							class={cn(
								'min-w-0 items-start py-3 pr-8 pl-3',
								hoveredPaletteName === palette.name && 'bg-accent text-accent-foreground',
								hoveredPaletteName !== null &&
									hoveredPaletteName !== palette.name &&
									'data-highlighted:bg-transparent data-highlighted:text-foreground'
							)}
						>
							<span class="grid min-w-0 flex-1 content-start gap-2 overflow-hidden">
								<span class="truncate text-sm font-medium text-inherit">{palette.name}</span>
								<PaletteSwatchStrip colors={palette.colors} />
							</span>
						</SelectItem>
						<span class="flex items-center gap-1 pr-2">
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								aria-label="Duplicate {palette.name}"
								onpointerdown={keepPaletteActionSeparate}
								onclick={(event) => {
									keepPaletteActionSeparate(event);
									onDuplicatePalette(palette);
									open = false;
								}}
							>
								<CopyIcon weight="bold" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="hover:text-destructive"
								aria-label="Delete {palette.name}"
								disabled={palette.source === 'wplace'}
								onpointerdown={keepPaletteActionSeparate}
								onclick={(event) => {
									keepPaletteActionSeparate(event);
									onDeletePalette(palette);
									open = false;
								}}
							>
								<TrashIcon weight="bold" />
							</Button>
						</span>
					</div>
				{/each}
			</div>
			<div class="border-t border-border p-2">
				<Button
					variant="ghost"
					class="w-full justify-start"
					onclick={() => {
						onNewPalette();
						open = false;
					}}
				>
					<PlusIcon weight="bold" />
					New palette
				</Button>
				<div class="mt-2 grid grid-cols-2 gap-2">
					<Button
						variant="outline"
						onclick={() => {
							onImportPalette();
							open = false;
						}}
					>
						<UploadIcon weight="bold" />
						Import
					</Button>
					<Button
						variant="outline"
						onclick={() => {
							open = false;
							exportOpen = true;
						}}
					>
						<DownloadIcon weight="bold" />
						Export
					</Button>
				</div>
			</div>
		</SelectContent>
	</Select>
	<!-- The palette picker anchors the format menu, since Export lives inside the closing picker. -->
	<DropdownMenu bind:open={exportOpen}>
		<DropdownMenuContent
			customAnchor={triggerRef}
			class="max-h-(--bits-dropdown-menu-content-available-height)"
		>
			{#each PALETTE_FORMATS as format (format.id)}
				{@const blocker = paletteFormatBlocker(format, currentPalette)}
				<DropdownMenuItem
					title={format.label}
					disabled={blocker !== undefined}
					onSelect={() => onExportPalette(format)}
				>
					<span class="min-w-0 flex-1 truncate">{format.apps}</span>
					<span class="shrink-0 text-muted-foreground">{blocker ?? `.${format.extension}`}</span>
				</DropdownMenuItem>
			{/each}
		</DropdownMenuContent>
	</DropdownMenu>
</div>
