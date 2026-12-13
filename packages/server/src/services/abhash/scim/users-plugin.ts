// SCIM Users, adapted from @better-auth/scim 1.6.23 (MIT, Copyright (c) 2024 -
// present, Bereket Engida). Better Auth 1.7 replaced that plugin with a model
// that needs new tables and a full reprovision; this keeps the 1.6 behaviour on
// the fork's own tokens. The token-management endpoints are left out: the
// fork's SCIM router issues and revokes tokens.
import type { Account, BetterAuthPlugin, User } from "better-auth";
import { HIDE_METADATA } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import type { Member } from "better-auth/plugins";
import { z } from "zod";
import { joinError } from "../access-rules/email-policy";
import { isFlagEnabled } from "../flags";
import { verifyScimBearer } from "./tokens";

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const MEDIA_TYPES = ["application/json", "application/scim+json"];

const STATUS_NAMES = {
	400: "BAD_REQUEST",
	401: "UNAUTHORIZED",
	403: "FORBIDDEN",
	404: "NOT_FOUND",
	409: "CONFLICT",
} as const;

const scimError = (
	status: keyof typeof STATUS_NAMES,
	detail: string,
	scimType?: string,
) => {
	const error = new APIError(STATUS_NAMES[status], {
		schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
		status: String(status),
		detail,
		...(scimType ? { scimType } : {}),
	});
	error.message = detail;
	return error;
};

type Ctx = {
	headers?: Headers;
	context: {
		baseURL: string;
		hasPlugin: (id: string) => boolean;
		adapter: {
			findOne: <T>(args: {
				model: string;
				where: { field: string; value: unknown; operator?: "in" }[];
			}) => Promise<T | null>;
			findMany: <T>(args: {
				model: string;
				where: { field: string; value: unknown; operator?: "in" | "eq" }[];
			}) => Promise<T[]>;
			create: <T>(args: {
				model: string;
				data: Record<string, unknown>;
			}) => Promise<T>;
			delete: (args: {
				model: string;
				where: { field: string; value: unknown }[];
			}) => Promise<void>;
			transaction: <T>(fn: () => Promise<T>) => Promise<T>;
		};
		internalAdapter: {
			createUser: (data: { email: string; name: string }) => Promise<User>;
			createAccount: (data: {
				userId: string;
				providerId: string;
				accountId: string;
				accessToken: string;
				refreshToken: string;
			}) => Promise<Account>;
			updateUser: (
				userId: string,
				data: Record<string, unknown>,
			) => Promise<User | null>;
			updateAccount: (
				id: string,
				data: Record<string, unknown>,
			) => Promise<Account | null>;
			deleteUserSessions: (userId: string) => Promise<void>;
		};
	};
	params?: Record<string, string>;
	query?: Record<string, unknown>;
	body?: unknown;
	json: (data: unknown) => unknown;
	setStatus: (status: number) => void;
	setHeader: (name: string, value: string) => void;
};

const authenticate = async (ctx: Ctx) => {
	if (!(await isFlagEnabled("scim.enabled"))) throw scimError(404, "Not found");
	const connection = await verifyScimBearer(ctx.headers?.get("authorization"));
	if (!connection) throw scimError(401, "Invalid SCIM token");
	return connection;
};

const resourceURL = (path: string, baseURL: string) =>
	new URL(
		path.replace(/^\/+/, ""),
		baseURL.endsWith("/") ? baseURL : `${baseURL}/`,
	).toString();

const apiUserSchema = z.object({
	userName: z.string().lowercase(),
	externalId: z.string().optional(),
	name: z
		.object({
			formatted: z.string().optional(),
			givenName: z.string().optional(),
			familyName: z.string().optional(),
		})
		.optional(),
	emails: z
		.array(z.object({ value: z.email(), primary: z.boolean().optional() }))
		.optional(),
	active: z.boolean().optional(),
});
type ApiUser = z.infer<typeof apiUserSchema>;
type ScimName = NonNullable<ApiUser["name"]>;

const patchSchema = z.object({
	schemas: z
		.array(z.string())
		.refine(
			(s) => s.includes("urn:ietf:params:scim:api:messages:2.0:PatchOp"),
			{
				message: "Invalid schemas for PatchOp",
			},
		),
	Operations: z.array(
		z.object({
			op: z
				.string()
				.toLowerCase()
				.default("replace")
				.pipe(z.enum(["replace", "add", "remove"])),
			path: z.string().optional(),
			value: z.any(),
		}),
	),
});
type PatchOperation = z.infer<typeof patchSchema>["Operations"][number];

const userResourceSchema = {
	id: USER_SCHEMA,
	schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
	name: "User",
	description: "User Account",
	attributes: [
		{
			name: "id",
			type: "string",
			multiValued: false,
			description: "Unique opaque identifier for the User",
			required: false,
			caseExact: true,
			mutability: "readOnly",
			returned: "default",
			uniqueness: "server",
		},
		{
			name: "userName",
			type: "string",
			multiValued: false,
			description:
				"Unique identifier for the User, typically used by the user to directly authenticate to the service provider",
			required: true,
			caseExact: false,
			mutability: "readWrite",
			returned: "default",
			uniqueness: "server",
		},
		{
			name: "displayName",
			type: "string",
			multiValued: false,
			description: "The name of the User, suitable for display to end-users.",
			required: false,
			caseExact: true,
			mutability: "readOnly",
			returned: "default",
			uniqueness: "none",
		},
		{
			name: "active",
			type: "boolean",
			multiValued: false,
			description:
				"A Boolean value indicating the User's administrative status.",
			required: false,
			mutability: "readWrite",
			returned: "default",
		},
		{
			name: "name",
			type: "complex",
			multiValued: false,
			description: "The components of the user's real name.",
			required: false,
			subAttributes: ["formatted", "familyName", "givenName"].map((name) => ({
				name,
				type: "string",
				multiValued: false,
				required: false,
				caseExact: false,
				mutability: "readWrite",
				returned: "default",
				uniqueness: "none",
			})),
		},
		{
			name: "emails",
			type: "complex",
			multiValued: true,
			description: "Email addresses for the user.",
			required: false,
			subAttributes: [
				{
					name: "value",
					type: "string",
					multiValued: false,
					required: false,
					caseExact: false,
					mutability: "readWrite",
					returned: "default",
					uniqueness: "server",
				},
				{
					name: "primary",
					type: "boolean",
					multiValued: false,
					required: false,
					mutability: "readWrite",
					returned: "default",
				},
			],
			mutability: "readWrite",
			returned: "default",
			uniqueness: "none",
		},
	],
	meta: {
		resourceType: "Schema",
		location: `/scim/v2/Schemas/${USER_SCHEMA}`,
	},
};

const userResourceType = {
	schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
	id: "User",
	name: "User",
	endpoint: "/Users",
	description: "User Account",
	schema: USER_SCHEMA,
	meta: {
		resourceType: "ResourceType",
		location: "/scim/v2/ResourceTypes/User",
	},
};

const withLocation = <T extends { meta: { location: string } }>(
	item: T,
	baseURL: string,
) => ({
	...item,
	meta: { ...item.meta, location: resourceURL(item.meta.location, baseURL) },
});

const accountIdFor = (userName: string, externalId?: string) =>
	externalId ?? userName;

const fullName = (email: string, name?: ScimName) => {
	if (!name) return email;
	const formatted = name.formatted?.trim() ?? "";
	if (formatted) return formatted;
	if (name.givenName && name.familyName) {
		return `${name.givenName} ${name.familyName}`;
	}
	return name.givenName || name.familyName || email;
};

const primaryEmail = (userName: string, emails?: ApiUser["emails"]) =>
	emails?.find((email) => email.primary)?.value ??
	emails?.[0]?.value ??
	userName;

const userResource = (
	baseURL: string,
	user: User,
	account?: Account | null,
) => ({
	id: user.id,
	externalId: account?.accountId,
	meta: {
		resourceType: "User",
		created: user.createdAt,
		lastModified: user.updatedAt,
		location: resourceURL(`/scim/v2/Users/${user.id}`, baseURL),
	},
	userName: user.email,
	name: { formatted: user.name },
	displayName: user.name,
	active: !(user as User & { banned?: boolean | null }).banned,
	emails: [{ primary: true, value: user.email }],
	schemas: [USER_SCHEMA],
});

type Patch = Record<string, unknown>;
type PatchMapping = {
	resource: "user" | "account";
	target: string;
	map: (user: User, value: unknown, patch: { user: Patch }) => unknown;
};

const splitName = (user: User, patch: { user: Patch }) =>
	((patch.user.name as string | undefined) ?? user.name).split(" ");

const patchMappings: Record<string, PatchMapping> = {
	"/active": {
		resource: "user",
		target: "banned",
		map: (_user, value) => value === false || value === "false",
	},
	"/name/formatted": {
		resource: "user",
		target: "name",
		map: (_user, value) => value,
	},
	"/name/givenName": {
		resource: "user",
		target: "name",
		map: (user, value, patch) =>
			fullName(user.email, {
				givenName: value as string,
				familyName: splitName(user, patch).slice(1).join(" ").trim(),
			}),
	},
	"/name/familyName": {
		resource: "user",
		target: "name",
		map: (user, value, patch) => {
			const parts = splitName(user, patch);
			return fullName(user.email, {
				givenName: (parts.slice(0, -1).join(" ") || parts.join(" ")).trim(),
				familyName: value as string,
			});
		},
	},
	"/externalId": {
		resource: "account",
		target: "accountId",
		map: (_user, value) => value,
	},
	"/userName": {
		resource: "user",
		target: "email",
		map: (_user, value) => (value as string).toLowerCase(),
	},
};

export const buildUserPatch = (user: User, operations: PatchOperation[]) => {
	const patch = { user: {} as Patch, account: {} as Patch };
	const apply = (value: unknown, op: "add" | "replace", path?: string) => {
		if (typeof value === "object" && value !== null && !Array.isArray(value)) {
			for (const [key, nested] of Object.entries(value)) {
				apply(nested, op, path ? `${path}.${key}` : key);
			}
			return;
		}
		if (!path) return;
		const normalized = `/${path.replace(/^\//, "").replaceAll(".", "/")}`;
		const mapping = patchMappings[normalized];
		if (!mapping) return;
		const next = mapping.map(user, value, patch);
		if (
			op === "add" &&
			mapping.resource === "user" &&
			(user as unknown as Record<string, unknown>)[mapping.target] === next
		) {
			return;
		}
		patch[mapping.resource][mapping.target] = next;
	};
	for (const operation of operations) {
		if (operation.op === "add" || operation.op === "replace") {
			apply(operation.value, operation.op, operation.path);
		}
	}
	return patch;
};

const FILTER_PATTERN =
	/^\s*(?<attribute>[^\s]+)\s+(?<op>eq|ne|co|sw|ew|pr)\s*(?:(?<value>"[^"]*"|[^\s]+))?\s*$/i;

export const parseUserFilter = (filter?: string) => {
	if (!filter) return [];
	const match = filter.match(FILTER_PATTERN);
	const attribute = match?.groups?.attribute;
	const op = match?.groups?.op?.toLowerCase();
	const value = match?.groups?.value;
	if (!attribute || !op || !value) {
		throw scimError(400, "Invalid filter expression", "invalidFilter");
	}
	if (op !== "eq") {
		throw scimError(
			400,
			`The operator "${op}" is not supported`,
			"invalidFilter",
		);
	}
	if (attribute !== "userName") {
		throw scimError(
			400,
			`The attribute "${attribute}" is not supported`,
			"invalidFilter",
		);
	}
	return [
		{
			field: "email",
			value: value.replaceAll('"', "").toLowerCase(),
			operator: "eq" as const,
		},
	];
};

const findMember = (ctx: Ctx, userId: string, organizationId: string) =>
	ctx.context.adapter.findOne<Member>({
		model: "member",
		where: [
			{ field: "organizationId", value: organizationId },
			{ field: "userId", value: userId },
		],
	});

/** A user is only visible to a connection that provisioned it, inside its organization. */
const findScimUser = async (
	ctx: Ctx,
	userId: string,
	connection: { providerId: string; organizationId: string },
) => {
	const account = await ctx.context.adapter.findOne<Account>({
		model: "account",
		where: [
			{ field: "userId", value: userId },
			{ field: "providerId", value: connection.providerId },
		],
	});
	if (!account) throw scimError(404, "User not found");
	if (!(await findMember(ctx, userId, connection.organizationId))) {
		throw scimError(404, "User not found");
	}
	const user = await ctx.context.adapter.findOne<User>({
		model: "user",
		where: [{ field: "id", value: userId }],
	});
	if (!user) throw scimError(404, "User not found");
	return { user, account };
};

const assertEmailAvailable = async (
	ctx: Ctx,
	email: string,
	userId: string,
) => {
	const existing = await ctx.context.adapter.findOne<User>({
		model: "user",
		where: [{ field: "email", value: email.toLowerCase() }],
	});
	if (existing && existing.id !== userId) {
		throw scimError(409, "Email already in use", "uniqueness");
	}
};

/**
 * `active` maps to the admin plugin's `banned` flag. Returns whether the
 * update deactivates the user, so their sessions can be revoked.
 */
const applyActive = (ctx: Ctx, update: Patch) => {
	if (!("banned" in update)) return false;
	const deactivating = update.banned === true;
	if (!ctx.context.hasPlugin("admin")) {
		if (deactivating) {
			throw scimError(
				400,
				"Setting `active: false` requires the admin plugin, which provides the enforced disabled-user state",
			);
		}
		Reflect.deleteProperty(update, "banned");
		return false;
	}
	if (deactivating) {
		update.banReason = "Deactivated via SCIM";
		return true;
	}
	update.banReason = null;
	update.banExpires = null;
	return false;
};

const options = (
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
	body?: z.ZodType,
) => ({
	method,
	...(body ? { body } : {}),
	metadata: {
		...HIDE_METADATA,
		allowedMediaTypes: method === "DELETE" ? [...MEDIA_TYPES, ""] : MEDIA_TYPES,
	},
});

const asCtx = (ctx: unknown) => ctx as Ctx;

export const abhashScimUsers = () =>
	({
		id: "abhash-scim-users",
		endpoints: {
			createScimUser: createAuthEndpoint(
				"/scim/v2/Users",
				options("POST", apiUserSchema) as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					const body = apiUserSchema.parse(ctx.body);
					const accountId = accountIdFor(body.userName, body.externalId);
					const existingAccount = await ctx.context.adapter.findOne<Account>({
						model: "account",
						where: [
							{ field: "accountId", value: accountId },
							{ field: "providerId", value: connection.providerId },
						],
					});
					if (existingAccount) {
						throw scimError(409, "User already exists", "uniqueness");
					}
					if (body.active === false) applyActive(ctx, { banned: true });

					const email = primaryEmail(body.userName, body.emails).toLowerCase();
					const existingUser = await ctx.context.adapter.findOne<User>({
						model: "user",
						where: [{ field: "email", value: email }],
					});
					// Linking an existing user by email would hand this token an account it never provisioned.
					if (existingUser) {
						throw scimError(409, "User already exists", "uniqueness");
					}
					const blocked = await joinError(connection.organizationId, email);
					if (blocked) throw scimError(403, blocked);

					let [user, account] = await ctx.context.adapter.transaction(
						async () => {
							const user = await ctx.context.internalAdapter.createUser({
								email,
								name: fullName(email, body.name),
							});
							const account = await ctx.context.internalAdapter.createAccount({
								userId: user.id,
								providerId: connection.providerId,
								accountId,
								accessToken: "",
								refreshToken: "",
							});
							if (
								!(await findMember(ctx, user.id, connection.organizationId))
							) {
								await ctx.context.adapter.create<Member>({
									model: "member",
									data: {
										userId: user.id,
										role: "member",
										createdAt: new Date(),
										organizationId: connection.organizationId,
									},
								});
							}
							return [user, account] as const;
						},
					);

					if (body.active === false) {
						const deactivation: Patch = { banned: true };
						applyActive(ctx, deactivation);
						user =
							(await ctx.context.internalAdapter.updateUser(
								user.id,
								deactivation,
							)) ?? user;
						await ctx.context.internalAdapter.deleteUserSessions(user.id);
					}

					const resource = userResource(ctx.context.baseURL, user, account);
					ctx.setStatus(201);
					ctx.setHeader("location", resource.meta.location);
					return ctx.json(resource);
				},
			),

			replaceScimUser: createAuthEndpoint(
				"/scim/v2/Users/:userId",
				options("PUT", apiUserSchema) as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					const body = apiUserSchema.parse(ctx.body);
					const userId = ctx.params?.userId ?? "";
					const { user, account } = await findScimUser(ctx, userId, connection);

					const email = primaryEmail(body.userName, body.emails).toLowerCase();
					const emailChanged = email !== user.email;
					if (emailChanged) await assertEmailAvailable(ctx, email, userId);

					const update: Patch = {
						email,
						name: fullName(email, body.name),
						updatedAt: new Date(),
						...(emailChanged ? { emailVerified: false } : {}),
						...(body.active !== undefined
							? { banned: body.active === false }
							: {}),
					};
					const deactivating = applyActive(ctx, update);

					const [updatedUser, updatedAccount] =
						await ctx.context.adapter.transaction(async () => [
							await ctx.context.internalAdapter.updateUser(userId, update),
							await ctx.context.internalAdapter.updateAccount(account.id, {
								accountId: accountIdFor(body.userName, body.externalId),
								updatedAt: new Date(),
							}),
						]);

					if (deactivating) {
						await ctx.context.internalAdapter.deleteUserSessions(userId);
					}
					return ctx.json(
						userResource(
							ctx.context.baseURL,
							updatedUser ?? user,
							updatedAccount,
						),
					);
				},
			),

			listScimUsers: createAuthEndpoint(
				"/scim/v2/Users",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					const filters = parseUserFilter(
						ctx.query?.filter as string | undefined,
					);
					const empty = {
						schemas: [LIST_SCHEMA],
						totalResults: 0,
						startIndex: 1,
						itemsPerPage: 0,
						Resources: [],
					};
					const accounts = await ctx.context.adapter.findMany<Account>({
						model: "account",
						where: [{ field: "providerId", value: connection.providerId }],
					});
					if (accounts.length === 0) return ctx.json(empty);
					const members = await ctx.context.adapter.findMany<Member>({
						model: "member",
						where: [
							{ field: "organizationId", value: connection.organizationId },
							{
								field: "userId",
								value: accounts.map((account) => account.userId),
								operator: "in",
							},
						],
					});
					if (members.length === 0) return ctx.json(empty);
					const users = await ctx.context.adapter.findMany<User>({
						model: "user",
						where: [
							{
								field: "id",
								value: members.map((member) => member.userId),
								operator: "in",
							},
							...filters,
						],
					});
					return ctx.json({
						schemas: [LIST_SCHEMA],
						totalResults: users.length,
						startIndex: 1,
						itemsPerPage: users.length,
						Resources: users.map((user) =>
							userResource(
								ctx.context.baseURL,
								user,
								accounts.find((account) => account.userId === user.id),
							),
						),
					});
				},
			),

			getScimUser: createAuthEndpoint(
				"/scim/v2/Users/:userId",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					const { user, account } = await findScimUser(
						ctx,
						ctx.params?.userId ?? "",
						connection,
					);
					return ctx.json(userResource(ctx.context.baseURL, user, account));
				},
			),

			patchScimUser: createAuthEndpoint(
				"/scim/v2/Users/:userId",
				options("PATCH", patchSchema) as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					const userId = ctx.params?.userId ?? "";
					const { user, account } = await findScimUser(ctx, userId, connection);
					const body = patchSchema.parse(ctx.body);
					const patch = buildUserPatch(user, body.Operations);
					if (
						Object.keys(patch.user).length === 0 &&
						Object.keys(patch.account).length === 0
					) {
						throw scimError(400, "No valid fields to update");
					}
					if (
						typeof patch.user.email === "string" &&
						patch.user.email !== user.email
					) {
						await assertEmailAvailable(ctx, patch.user.email, userId);
						patch.user.emailVerified = false;
					}
					const deactivating = applyActive(ctx, patch.user);
					await Promise.all([
						Object.keys(patch.user).length > 0
							? ctx.context.internalAdapter.updateUser(userId, {
									...patch.user,
									updatedAt: new Date(),
								})
							: null,
						Object.keys(patch.account).length > 0
							? ctx.context.internalAdapter.updateAccount(account.id, {
									...patch.account,
									updatedAt: new Date(),
								})
							: null,
					]);
					if (deactivating) {
						await ctx.context.internalAdapter.deleteUserSessions(userId);
					}
					ctx.setStatus(204);
					return;
				},
			),

			// The fork's before hook suspends in-scope users and answers 204, so
			// this only runs for users the connection cannot see.
			deleteScimUser: createAuthEndpoint(
				"/scim/v2/Users/:userId",
				options("DELETE") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					const connection = await authenticate(ctx);
					await findScimUser(ctx, ctx.params?.userId ?? "", connection);
					ctx.setStatus(204);
					return;
				},
			),

			getScimServiceProviderConfig: createAuthEndpoint(
				"/scim/v2/ServiceProviderConfig",
				options("GET") as never,
				async (raw) =>
					asCtx(raw).json({
						patch: { supported: true },
						bulk: { supported: false },
						filter: { supported: true },
						changePassword: { supported: false },
						sort: { supported: false },
						etag: { supported: false },
						authenticationSchemes: [
							{
								name: "OAuth Bearer Token",
								description:
									"Authentication scheme using the Authorization header with a bearer token tied to an organization.",
								specUri: "http://www.rfc-editor.org/info/rfc6750",
								type: "oauthbearertoken",
								primary: true,
							},
						],
						schemas: [
							"urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
						],
						meta: { resourceType: "ServiceProviderConfig" },
					}),
			),

			getScimSchemas: createAuthEndpoint(
				"/scim/v2/Schemas",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					return ctx.json({
						totalResults: 1,
						itemsPerPage: 1,
						startIndex: 1,
						schemas: [LIST_SCHEMA],
						Resources: [withLocation(userResourceSchema, ctx.context.baseURL)],
					});
				},
			),

			getScimSchema: createAuthEndpoint(
				"/scim/v2/Schemas/:schemaId",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					if (ctx.params?.schemaId !== userResourceSchema.id) {
						throw scimError(404, "Schema not found");
					}
					return ctx.json(
						withLocation(userResourceSchema, ctx.context.baseURL),
					);
				},
			),

			getScimResourceTypes: createAuthEndpoint(
				"/scim/v2/ResourceTypes",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					return ctx.json({
						totalResults: 1,
						itemsPerPage: 1,
						startIndex: 1,
						schemas: [LIST_SCHEMA],
						Resources: [withLocation(userResourceType, ctx.context.baseURL)],
					});
				},
			),

			getScimResourceType: createAuthEndpoint(
				"/scim/v2/ResourceTypes/:resourceTypeId",
				options("GET") as never,
				async (raw) => {
					const ctx = asCtx(raw);
					if (ctx.params?.resourceTypeId !== userResourceType.id) {
						throw scimError(404, "Resource type not found");
					}
					return ctx.json(withLocation(userResourceType, ctx.context.baseURL));
				},
			),
		},
	}) satisfies BetterAuthPlugin;
