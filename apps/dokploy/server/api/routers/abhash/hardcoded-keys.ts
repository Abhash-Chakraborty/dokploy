import {
	findApplicationById,
	findComposeById,
	findGithubById,
	updateApplication,
	updateCompose,
} from "@dokploy/server";
import { maskEnvText } from "@dokploy/server/services/abhash/agents/redact";
import { isFlagEnabled } from "@dokploy/server/services/abhash/flags";
import {
	missingSecretPrGrants,
	SECRET_PR_GRANTS,
} from "@dokploy/server/services/abhash/github/app-grants";
import { installationGrants } from "@dokploy/server/services/abhash/github/hub";
import {
	envHasVariable,
	type HeldSource,
	maskLiteral,
	planHeldMove,
	setEnvVariable,
	VARIABLE_NAME,
} from "@dokploy/server/services/abhash/secrets/compose-rewrite";
import { maskPreview } from "@dokploy/server/services/abhash/secrets/detect";
import {
	dropRepoFinding,
	getRepoScan,
	HELD_LABEL,
	heldHits,
	type KeyServiceType,
	publicFinding,
	repoFindingView,
	saveRepoScan,
} from "@dokploy/server/services/abhash/secrets/hardcoded-keys";
import {
	patchFile,
	unifiedDiff,
} from "@dokploy/server/services/abhash/secrets/repo-patch";
import {
	locateRepoSecret,
	openSecretPullRequest,
	scanRepository,
} from "@dokploy/server/services/abhash/secrets/repo-scan";
import { createSecret } from "@dokploy/server/services/abhash/vault/secrets";
import {
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { parse } from "dotenv";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const service = z.object({
	serviceType: z.enum(["application", "compose"]),
	serviceId: z.string().min(1),
});

const moveInput = service.extend({
	findingId: z.string().min(1),
	name: z.string().regex(VARIABLE_NAME, "Use capital letters, digits and _"),
});

type ServiceInput = z.infer<typeof service>;

const loadService = async ({ serviceType, serviceId }: ServiceInput) => {
	if (serviceType === "application") {
		const app = await findApplicationById(serviceId);
		return {
			type: serviceType as KeyServiceType,
			id: serviceId,
			name: app.name,
			appName: app.appName,
			environmentId: app.environmentId,
			env: app.env ?? "",
			held: {
				buildArgs: app.buildArgs,
				command: app.command,
				env: app.env,
			},
			github:
				app.sourceType === "github" &&
				app.githubId &&
				app.owner &&
				app.repository &&
				app.branch
					? {
							githubId: app.githubId,
							owner: app.owner,
							repo: app.repository,
							branch: app.branch,
						}
					: null,
		};
	}
	const compose = await findComposeById(serviceId);
	return {
		type: serviceType as KeyServiceType,
		id: serviceId,
		name: compose.name,
		appName: compose.appName,
		environmentId: compose.environmentId,
		env: compose.env ?? "",
		held: {
			composeFile: compose.sourceType === "raw" ? compose.composeFile : null,
			command: compose.command,
			env: compose.env,
		},
		github:
			compose.sourceType === "github" &&
			compose.githubId &&
			compose.owner &&
			compose.repository &&
			compose.branch
				? {
						githubId: compose.githubId,
						owner: compose.owner,
						repo: compose.repository,
						branch: compose.branch,
					}
				: null,
	};
};

type LoadedService = Awaited<ReturnType<typeof loadService>>;

const saveHeld = async (
	svc: LoadedService,
	changes: Partial<Record<HeldSource, string>>,
) => {
	if (svc.type === "application") {
		const command = changes.command;
		await updateApplication(svc.id, {
			...(changes.env !== undefined && { env: changes.env }),
			...(changes.buildArgs !== undefined && { buildArgs: changes.buildArgs }),
			...(command !== undefined && { command }),
		});
		return;
	}
	await updateCompose(svc.id, {
		...(changes.env !== undefined && { env: changes.env }),
		...(changes.composeFile !== undefined && {
			composeFile: changes.composeFile,
		}),
		...(changes.command !== undefined && { command: changes.command }),
	});
};

const assertFreeName = (env: string, name: string, value: string) => {
	if (envHasVariable(env, name) && parse(env)[name] !== value) {
		throw new TRPCError({
			code: "CONFLICT",
			message: `${name} is already set to something else. Pick another name.`,
		});
	}
};

const findHeld = (svc: LoadedService, findingId: string) => {
	const hit = heldHits(svc.held).find((h) => h.id === findingId);
	if (!hit) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "That key is gone. Scan again to refresh the list.",
		});
	}
	return hit;
};

const providerFor = async (svc: LoadedService) => {
	if (!svc.github) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: "This service doesn't deploy from a GitHub App repository",
		});
	}
	return {
		repo: svc.github,
		provider: await findGithubById(svc.github.githubId),
	};
};

const findRepo = async (svc: LoadedService, findingId: string) => {
	const scan = await getRepoScan(svc.type, svc.id);
	const finding = scan?.findings.find(
		(f) => repoFindingView(f).id === findingId,
	);
	if (!finding) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "That key is gone. Scan the repository again.",
		});
	}
	const { repo, provider } = await providerFor(svc);
	const located = await locateRepoSecret(
		provider,
		repo,
		repo.branch,
		finding,
	).catch((error: unknown) => {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: error instanceof Error ? error.message : "File not found",
		});
	});
	return { finding, repo, provider, ...located };
};

const prPlan = async (svc: LoadedService, input: z.infer<typeof moveInput>) => {
	const found = await findRepo(svc, input.findingId);
	const patch = patchFile({
		path: found.finding.path,
		content: found.file.text,
		line: found.hit.line,
		column: found.hit.column,
		value: found.hit.value,
		name: input.name,
	});
	if (!patch) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Dokploy can't rewrite this file type. Replace the key with an environment lookup by hand.",
		});
	}
	const masked = (text: string) =>
		maskLiteral(text, found.hit.value, found.hit.preview);
	const diff = unifiedDiff(
		patch.path,
		masked(patch.before),
		masked(patch.after),
	);
	const missing = await installationGrants(found.provider)
		.then(missingSecretPrGrants)
		.catch(() => SECRET_PR_GRANTS.map((g) => g.permission as string));
	return { found, patch, diff, missing };
};

export const abhashHardcodedKeysRouter = createTRPCRouter({
	list: protectedProcedure.input(service).query(async ({ ctx, input }) => {
		await checkServiceAccess(ctx, input.serviceId, "read");
		const svc = await loadService(input);
		const scan = await getRepoScan(svc.type, svc.id);
		return {
			held: heldHits(svc.held).map(publicFinding),
			repo: scan
				? {
						scannedAt: scan.scannedAt,
						filesScanned: scan.filesScanned,
						truncated: scan.truncated,
						repository: scan.repository,
						branch: scan.branch,
						findings: scan.findings.map(repoFindingView),
					}
				: null,
			canScanRepository: Boolean(svc.github),
			vaultEnabled: await isFlagEnabled("vault.enabled"),
		};
	}),

	scanRepository: protectedProcedure
		.input(service)
		.mutation(async ({ ctx, input }) => {
			await checkServiceAccess(ctx, input.serviceId, "read");
			const svc = await loadService(input);
			const { repo, provider } = await providerFor(svc);
			const scan = await scanRepository(provider, repo).catch(
				(error: unknown) => {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message:
							error instanceof Error
								? `GitHub refused the scan: ${error.message}`
								: "GitHub refused the scan",
					});
				},
			);
			await saveRepoScan(
				svc.type,
				svc.id,
				{
					...scan,
					branch: repo.branch,
					repository: `${repo.owner}/${repo.repo}`,
					scannedAt: new Date().toISOString(),
				},
				ctx.user.id,
			);
			return {
				filesScanned: scan.filesScanned,
				findings: scan.findings.length,
				truncated: scan.truncated,
			};
		}),

	previewMove: protectedProcedure
		.input(moveInput.extend({ target: z.enum(["env", "vault"]) }))
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				envVars: ["write"],
			});
			const svc = await loadService(input);
			const hit = findHeld(svc, input.findingId);
			const plan = (() => {
				try {
					return planHeldMove({
						source: hit.source as HeldSource,
						text: hit.text,
						value: hit.value,
						name: input.name,
						target: input.target,
					});
				} catch (error) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: error instanceof Error ? error.message : String(error),
					});
				}
			})();
			// Env and build args hold other values too; only names and references stay visible.
			const masked = (text: string) =>
				plan.source === "env" || plan.source === "buildArgs"
					? maskEnvText(text)
					: maskLiteral(text, hit.value, hit.preview);
			return {
				source: HELD_LABEL[plan.source],
				count: plan.count,
				diff: unifiedDiff(
					HELD_LABEL[plan.source],
					masked(plan.before),
					masked(plan.after),
				),
				envLine: plan.envEntry
					? `${plan.envEntry.name}=${plan.secret ? plan.envEntry.value : maskPreview(plan.envEntry.value)}`
					: null,
				vaultSecret: plan.secret?.name ?? null,
			};
		}),

	applyMove: protectedProcedure
		.input(moveInput.extend({ target: z.enum(["env", "vault"]) }))
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				envVars: ["write"],
			});
			const svc = await loadService(input);
			const hit = findHeld(svc, input.findingId);
			const source = hit.source as HeldSource;
			let plan: ReturnType<typeof planHeldMove>;
			try {
				plan = planHeldMove({
					source,
					text: hit.text,
					value: hit.value,
					name: input.name,
					target: input.target,
				});
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : String(error),
				});
			}
			if (plan.envEntry)
				assertFreeName(svc.env, plan.envEntry.name, plan.envEntry.value);
			if (plan.secret) {
				if (!(await isFlagEnabled("vault.enabled"))) {
					throw new TRPCError({
						code: "PRECONDITION_FAILED",
						message: "Turn the Vault on first",
					});
				}
				await createSecret({
					organizationId: ctx.session.activeOrganizationId,
					name: plan.secret.name,
					description: `Moved out of ${svc.name}`,
					scopeType: "environment",
					scopeId: svc.environmentId,
					value: plan.secret.value,
					userId: ctx.user.id,
				}).catch((error: unknown) => {
					throw new TRPCError({
						code: "CONFLICT",
						message: error instanceof Error ? error.message : String(error),
					});
				});
			}
			const changes: Partial<Record<HeldSource, string>> = {
				[source]: plan.after,
			};
			if (plan.envEntry) {
				const env = source === "env" ? plan.after : svc.env;
				changes.env = setEnvVariable(
					env,
					plan.envEntry.name,
					plan.envEntry.value,
				);
			}
			await saveHeld(svc, changes);
			await audit(ctx, {
				action: "update",
				resourceType: svc.type,
				resourceId: svc.id,
				resourceName: svc.appName,
				metadata: {
					hardcodedKey: "moved",
					from: HELD_LABEL[source],
					variable: input.name,
					to: input.target,
					rule: hit.rule,
				},
			});
			return { rotateUrl: hit.rotateUrl };
		}),

	previewPullRequest: protectedProcedure
		.input(moveInput)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				envVars: ["write"],
			});
			const svc = await loadService(input);
			const { found, patch, diff, missing } = await prPlan(svc, input);
			return {
				path: patch.path,
				language: patch.language,
				note: patch.note,
				diff,
				missingGrants: missing,
				repository: `${found.repo.owner}/${found.repo.repo}`,
				envLine: `${input.name}=${found.hit.preview}`,
			};
		}),

	openPullRequest: protectedProcedure
		.input(moveInput)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				envVars: ["write"],
			});
			const svc = await loadService(input);
			const { found, patch, diff, missing } = await prPlan(svc, input);
			assertFreeName(svc.env, input.name, found.hit.value);
			await saveHeld(svc, {
				env: setEnvVariable(svc.env, input.name, found.hit.value),
			});
			const view = repoFindingView(found.finding);
			let pullRequest: { url: string; number: number } | null = null;
			if (missing.length === 0) {
				const stamp = new Date()
					.toISOString()
					.replace(/[-:T]/g, "")
					.slice(0, 14);
				pullRequest = await openSecretPullRequest(found.provider, {
					owner: found.repo.owner,
					repo: found.repo.repo,
					base: found.repo.branch,
					branch: `dokploy/move-${input.name.toLowerCase().replace(/_/g, "-")}-${stamp}`,
					title: `Read ${input.name} from the environment`,
					message: `Read ${input.name} from the environment\n\nThe value now lives in the Dokploy service env for ${svc.name}.`,
					body: [
						`\`${patch.path}\` had a hard-coded ${view.ruleLabel.toLowerCase()} on line ${found.hit.line}. This change reads it from \`${input.name}\` instead, which Dokploy already set on **${svc.name}**.`,
						"",
						"The old value stays in git history, so rotate the key after merging.",
						patch.note ? `\n${patch.note}` : "",
					].join("\n"),
					files: [{ path: patch.path, content: patch.after }],
				}).catch((error: unknown) => {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: `${input.name} is in the env now, but GitHub refused the pull request: ${error instanceof Error ? error.message : String(error)}`,
					});
				});
				await dropRepoFinding(svc.type, svc.id, input.findingId);
			}
			await audit(ctx, {
				action: "update",
				resourceType: svc.type,
				resourceId: svc.id,
				resourceName: svc.appName,
				metadata: {
					hardcodedKey: pullRequest ? "pull-request" : "patch",
					path: patch.path,
					variable: input.name,
					rule: found.hit.rule,
					pullRequest: pullRequest?.url,
				},
			});
			return {
				pullRequest,
				patch: pullRequest ? null : diff,
				note: patch.note,
				missingGrants: missing,
				rotateUrl: view.rotateUrl,
			};
		}),
});
