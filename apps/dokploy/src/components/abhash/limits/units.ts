import { createConverter } from "~/components/ui/number-input";

const formatNumber = (value: number, decimals = 2): string =>
	Number.isInteger(value) ? String(value) : value.toFixed(decimals);

export const CPU_STEP = 0.25;
export const MEMORY_STEP_MB = 256;

/** Docker takes CPU in billionths of a core. */
export const cpuConverter = createConverter(1_000_000_000, (cpu) =>
	cpu <= 0 ? "" : `${formatNumber(cpu)} CPU`,
);

/** Docker takes memory in bytes. */
export const memoryConverter = createConverter(1024 * 1024, (mb) => {
	if (mb <= 0) return "";
	return mb >= 1024
		? `${formatNumber(mb / 1024)} GB`
		: `${formatNumber(mb)} MB`;
});

export const showCpu = (value?: string | null) =>
	cpuConverter.formatDisplay(cpuConverter.toValue(value ?? undefined));

export const showMemory = (value?: string | null) =>
	memoryConverter.formatDisplay(memoryConverter.toValue(value ?? undefined));
