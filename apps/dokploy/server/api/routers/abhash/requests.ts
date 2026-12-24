import { assertServerAccess } from "@dokploy/server";
import {
	isAccessLogOn,
	MAX_ROWS,
	readAccessLogHours,
	readAccessLogRows,
	STATUS_RANGES,
} from "@dokploy/server/services/abhash/access-log";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const target = z.object({ serverId: z.string().min(1).nullable() });
const range = target.extend({
	start: z.string().datetime(),
	end: z.string().datetime(),
});

const unreadable = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: `Could not read the access log: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
	});

export const abhashRequestsRouter = createTRPCRouter({
	status: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		try {
			return { on: await isAccessLogOn(input.serverId) };
		} catch (error) {
			throw unreadable(error);
		}
	}),

	rows: adminProcedure
		// Nested filters do not fit in a GET query string.
		.meta({
			openapi: {
				path: "/access-log-rows",
				method: "POST",
				override: true,
				enabled: false,
			},
		})
		.input(
			range.extend({
				host: z.string().trim().max(200).optional(),
				status: z.array(z.enum(STATUS_RANGES)).optional(),
				sort: z
					.object({ id: z.enum(["time", "RequestPath"]), desc: z.boolean() })
					.optional(),
				pageIndex: z.number().int().min(0).default(0),
				pageSize: z.number().int().min(1).max(100).default(10),
			}),
		)
		.query(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			let rows: Awaited<ReturnType<typeof readAccessLogRows>>;
			try {
				rows = await readAccessLogRows(input.serverId, {
					start: new Date(input.start),
					end: new Date(input.end),
					host: input.host || undefined,
					status: input.status?.length ? input.status : undefined,
				});
			} catch (error) {
				throw unreadable(error);
			}
			if (input.sort) {
				const { id, desc } = input.sort;
				const direction = desc ? -1 : 1;
				rows = [...rows].sort(
					(a, b) =>
						direction * String(a[id] ?? "").localeCompare(String(b[id] ?? "")),
				);
			}
			const from = input.pageIndex * input.pageSize;
			return {
				data: rows.slice(from, from + input.pageSize),
				totalCount: rows.length,
				capped: rows.length >= MAX_ROWS,
			};
		}),

	hours: adminProcedure.input(range).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		try {
			return await readAccessLogHours(input.serverId, {
				start: new Date(input.start),
				end: new Date(input.end),
			});
		} catch (error) {
			throw unreadable(error);
		}
	}),
});
