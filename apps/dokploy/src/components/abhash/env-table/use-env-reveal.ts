import { useCallback, useEffect, useState } from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { api } from "~/utils/api";
import { fillMaskedValues, hasMaskedValues } from "./env-rows";

export type RevealTargetType =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql"
	| "project"
	| "environment";

export type RevealResult = {
	env: string;
	buildArgs?: string | null;
	buildSecrets?: string | null;
	previewEnv?: string | null;
	previewBuildArgs?: string | null;
	previewBuildSecrets?: string | null;
};

export type RevealField = keyof RevealResult;

export type RevealConfig = {
	target: RevealTargetType;
	id: string;
	fields?: Record<string, RevealField>;
	onRevealed?: (result: RevealResult) => void;
};

const errorCode = (error: unknown) =>
	(error as { data?: { code?: string } } | null)?.data?.code;

export const useEnvReveal = () => {
	const mutation = api.secrets.reveal.useMutation();
	const reveal = useCallback(
		async (target: RevealTargetType, id: string) => {
			try {
				return (await mutation.mutateAsync({ target, id })) as RevealResult;
			} catch (error) {
				if (errorCode(error) === "FORBIDDEN") {
					toast.info("You can see names but not values");
				} else {
					toast.error("Couldn't load the values");
				}
				return null;
			}
		},
		[mutation.mutateAsync],
	);
	return { reveal, isRevealing: mutation.isPending };
};

const defaultFields: Record<string, RevealField> = {
	env: "env",
	buildArgs: "buildArgs",
	buildSecrets: "buildSecrets",
};

// Revealed text becomes the form's baseline so it doesn't read as an unsaved
// change, while anything typed before revealing stays dirty on top of it.
export const applyRevealToForm = <T extends FieldValues>(
	typedForm: UseFormReturn<T>,
	result: RevealResult,
	fields: Record<string, RevealField> = defaultFields,
) => {
	const form = typedForm as unknown as UseFormReturn<FieldValues>;
	const current = form.getValues();
	const wasDirty = form.formState.isDirty;
	const baseline: FieldValues = { ...current };
	const edits: [string, string][] = [];
	for (const [field, key] of Object.entries(fields)) {
		const revealed = result[key];
		if (!(field in current) || revealed === undefined) continue;
		baseline[field] = revealed ?? "";
		const filled = fillMaskedValues(
			String(current[field] ?? ""),
			revealed ?? "",
		);
		if (wasDirty && filled !== (revealed ?? "")) edits.push([field, filled]);
	}
	form.reset(baseline);
	for (const [field, value] of edits) {
		form.setValue(field, value, { shouldDirty: true });
	}
};

export const useRevealIntoForm = <T extends FieldValues>(
	form: UseFormReturn<T>,
	config?: RevealConfig,
) => {
	const { reveal, isRevealing } = useEnvReveal();
	const fields = config?.fields ?? defaultFields;
	const needsReveal = () =>
		Object.keys(fields).some((field) =>
			hasMaskedValues(
				form.getValues(field as never) as unknown as string | undefined,
			),
		);
	const revealNow = async () => {
		if (!config || !needsReveal()) return true;
		const result = await reveal(config.target, config.id);
		if (!result) return false;
		config.onRevealed?.(result);
		applyRevealToForm(form, result, fields);
		return true;
	};
	return { revealNow, isRevealing, canReveal: !!config };
};

export type EnvView = "raw" | "table";
const VIEW_KEY = "dokploy:env-view";
const VIEW_EVENT = "dokploy:env-view";

const readView = (): EnvView => {
	if (typeof window === "undefined") return "raw";
	return window.localStorage.getItem(VIEW_KEY) === "table" ? "table" : "raw";
};

export const useEnvView = () => {
	const [view, setViewState] = useState<EnvView>("raw");
	useEffect(() => {
		setViewState(readView());
		const sync = () => setViewState(readView());
		window.addEventListener(VIEW_EVENT, sync);
		window.addEventListener("storage", sync);
		return () => {
			window.removeEventListener(VIEW_EVENT, sync);
			window.removeEventListener("storage", sync);
		};
	}, []);
	const setView = useCallback((next: EnvView) => {
		window.localStorage.setItem(VIEW_KEY, next);
		window.dispatchEvent(new Event(VIEW_EVENT));
	}, []);
	return [view, setView] as const;
};

export const useRevealedBaseline = () => {
	const [revealed, setRevealed] = useState<RevealResult | null>(null);
	const pick = (key: RevealField, fallback: string | null | undefined) =>
		revealed ? (revealed[key] ?? "") : (fallback ?? "");
	return { revealed, setRevealed, pick };
};
