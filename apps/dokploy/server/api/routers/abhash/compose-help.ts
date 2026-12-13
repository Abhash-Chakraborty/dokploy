import {
	baseDomainHost,
	cloneCompose,
	execAsync,
	execAsyncRemote,
	findComposeById,
	updateCompose,
} from "@dokploy/server";
import {
	type ComposeWarning,
	missingEnv,
	parseEnvText,
} from "@dokploy/server/services/abhash/compose/analysis";
import { analyzeComposeService } from "@dokploy/server/services/abhash/compose/source";
import { getPlatformDefaults } from "@dokploy/server/services/abhash/platform-defaults";
import { setEnvVariable } from "@dokploy/server/services/abhash/secrets/compose-rewrite";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

type ComposeRow = Awaited<ReturnType<typeof findComposeById>>;

// Dokploy suffixes service names when "randomize" is on, and domains point at
// the suffixed name.
const deployedName = (compose: ComposeRow, service: string) =>
	compose.randomize && compose.suffix
		? `${service}-${compose.suffix}`
		: service;

// Randomize suffixes container_name and stacks ignore it, so the clash the
// warning describes can't happen there.
const relevantWarning = (compose: ComposeRow, warning: ComposeWarning) =>
	warning.kind !== "container-name" ||
	(!(compose.randomize && compose.suffix) && compose.composeType !== "stack");

export const abhashComposeHelpRouter = createTRPCRouter({
	analyze: protectedProcedure
		.input(
			z.object({
				composeId: z.string().min(1),
				fetch: z.boolean().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.composeId, {
				service: [input.fetch ? "create" : "read"],
			});
			const compose = await findComposeById(input.composeId);
			if (input.fetch && compose.sourceType !== "raw") {
				const command = await cloneCompose(compose);
				if (compose.serverId) await execAsyncRemote(compose.serverId, command);
				else await execAsync(command);
			}
			const analysis = await analyzeComposeService(compose);
			if (!analysis) {
				return {
					state: "missing" as const,
					sourceType: compose.sourceType,
				};
			}
			const setKeys = parseEnvText(compose.env ?? "");
			const missing = new Set(
				missingEnv(analysis, compose.env ?? "").map((v) => v.key),
			);
			const { baseDomain } = await getPlatformDefaults();
			const several = analysis.suggestedDomains.length > 1;
			return {
				state: "ok" as const,
				sourceType: compose.sourceType,
				composeType: compose.composeType,
				error: analysis.error,
				services: analysis.services,
				include: analysis.include,
				warnings: analysis.warnings.filter((w) => relevantWarning(compose, w)),
				env: analysis.env.map((v) => ({
					...v,
					isSet: setKeys.has(v.key),
					missing: missing.has(v.key),
				})),
				domains: analysis.suggestedDomains.map(({ service, port }) => {
					const serviceName = deployedName(compose, service);
					const hostLabel = several
						? `${service}-${compose.appName}`
						: compose.appName;
					return {
						service,
						serviceName,
						port,
						reason:
							analysis.services.find((s) => s.name === service)?.httpGuess
								?.reason ?? "",
						hostLabel,
						previewHost: baseDomain
							? baseDomainHost(hostLabel, baseDomain)
							: null,
					};
				}),
			};
		}),

	addMissingEnv: protectedProcedure
		.input(
			z.object({
				composeId: z.string().min(1),
				keys: z.array(z.string().min(1)).optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.composeId, {
				envVars: ["write"],
			});
			const compose = await findComposeById(input.composeId);
			const analysis = await analyzeComposeService(compose);
			if (!analysis) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Fetch the repository first so Dokploy can read the file.",
				});
			}
			const wanted = input.keys ? new Set(input.keys) : null;
			const toAdd = missingEnv(analysis, compose.env ?? "").filter(
				(v) => !wanted || wanted.has(v.key),
			);
			if (!toAdd.length) return { added: [] as string[] };
			const env = toAdd.reduce(
				(text, v) => setEnvVariable(text, v.key, v.default ?? ""),
				compose.env ?? "",
			);
			await updateCompose(input.composeId, { env });
			await audit(ctx, {
				action: "update",
				resourceType: "compose",
				resourceId: input.composeId,
				resourceName: compose.name,
				metadata: { addedEnv: toAdd.map((v) => v.key) },
			});
			return { added: toAdd.map((v) => v.key) };
		}),
});
