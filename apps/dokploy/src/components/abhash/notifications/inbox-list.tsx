import { useRouter } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	DropdownMenuItem,
	DropdownMenuLabel,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Item = RouterOutputs["inbox"]["list"]["items"][number];

const DOT: Record<Item["severity"], string> = {
	info: "bg-muted-foreground/50",
	warning: "bg-amber-500",
	critical: "bg-red-500",
};

export const useInbox = () =>
	api.inbox.list.useQuery(undefined, {
		refetchInterval: 30_000,
		refetchOnWindowFocus: true,
	});

const DevopsAnswer = ({ item }: { item: Item }) => {
	const utils = api.useUtils();
	const decide = api.devops.decide.useMutation();
	const answer = async (approve: boolean) => {
		if (!item.ref) return;
		await decide
			.mutateAsync({ id: item.ref, approve })
			.then(async () => {
				toast.success(approve ? "Approved" : "Declined");
				await Promise.all([
					utils.inbox.list.invalidate(),
					utils.devops.list.invalidate(),
				]);
			})
			.catch((error: { message: string }) => toast.error(error.message));
	};
	return (
		<div className="mx-3 mb-2 flex gap-2">
			<Button
				size="sm"
				onClick={() => answer(true)}
				isLoading={decide.isPending && decide.variables?.approve === true}
			>
				<Check className="size-3.5" />
				Approve
			</Button>
			<Button
				size="sm"
				variant="outline"
				onClick={() => answer(false)}
				isLoading={decide.isPending && decide.variables?.approve === false}
			>
				<X className="size-3.5" />
				Decline
			</Button>
		</div>
	);
};

/**
 * The bell's notifications: failures, security events, and DevOps requests
 * and answers. Opening one marks it read and goes to the page it is about.
 */
export const InboxList = () => {
	const router = useRouter();
	const utils = api.useUtils();
	const { data } = useInbox();
	const markRead = api.inbox.markRead.useMutation({
		onSuccess: () => utils.inbox.list.invalidate(),
	});
	const items = data?.items ?? [];

	return (
		<>
			<div className="flex items-center justify-between pr-1">
				<DropdownMenuLabel>Notifications</DropdownMenuLabel>
				{(data?.unread ?? 0) > 0 && (
					<Button
						variant="ghost"
						size="sm"
						className="h-7 text-xs"
						onClick={() => markRead.mutate({})}
					>
						Mark all read
					</Button>
				)}
			</div>
			{items.length === 0 ? (
				<DropdownMenuItem disabled>Nothing new</DropdownMenuItem>
			) : (
				items.map((item) => (
					<div key={item.id} className="flex flex-col">
						<DropdownMenuItem
							className="flex items-start gap-2.5 p-3"
							onSelect={() => {
								if (!item.readAt) markRead.mutate({ ids: [item.id] });
								if (item.link) router.history.push(item.link);
							}}
						>
							<span
								className={cn(
									"mt-1.5 size-2 shrink-0 rounded-full",
									item.readAt ? "bg-transparent" : DOT[item.severity],
								)}
								aria-hidden
							/>
							<div className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span
									className={cn(
										"text-sm break-words",
										!item.readAt && "font-medium",
									)}
								>
									{item.title}
								</span>
								{item.facts.slice(0, 3).map((fact) => (
									<span
										key={fact.name}
										className="line-clamp-2 text-xs break-words text-muted-foreground"
									>
										{fact.name}: {fact.value}
									</span>
								))}
								<span className="text-[11px] text-muted-foreground">
									{formatDistanceToNow(new Date(item.createdAt), {
										addSuffix: true,
									})}
								</span>
							</div>
						</DropdownMenuItem>
						{item.waiting && <DevopsAnswer item={item} />}
					</div>
				))
			)}
		</>
	);
};
