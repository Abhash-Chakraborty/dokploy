import { addDays, format } from "date-fns";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

export type ExternalFields = {
	expiresAt: string;
	sponsorUserId: string;
	note: string;
};

const NO_SPONSOR = "none";

export const defaultEndDate = () =>
	format(addDays(new Date(), 30), "yyyy-MM-dd");

/** The end date ends the day, local time: access lasts through that date. */
export const endOfDay = (value: string) =>
	value ? new Date(`${value}T23:59:59`) : null;

/** End date, sponsor and note for an external member or invitation. */
export const ExternalFieldsForm = ({
	value,
	onChange,
	excludeUserId,
	idPrefix,
}: {
	value: ExternalFields;
	onChange: (value: ExternalFields) => void;
	excludeUserId?: string;
	idPrefix: string;
}) => {
	const { data: members } = api.access.members.list.useQuery();
	const sponsors = (members ?? []).filter(
		(m) =>
			!m.external &&
			m.userId !== excludeUserId &&
			!m.user.email.endsWith("@agents.invalid"),
	);
	return (
		<div className="grid gap-4 sm:grid-cols-2">
			<div className="flex flex-col gap-1.5">
				<Label htmlFor={`${idPrefix}-ends`}>End date</Label>
				<Input
					id={`${idPrefix}-ends`}
					type="date"
					min={format(addDays(new Date(), 1), "yyyy-MM-dd")}
					value={value.expiresAt}
					onChange={(event) =>
						onChange({ ...value, expiresAt: event.target.value })
					}
				/>
				<p className="text-xs text-muted-foreground">
					Suspended after this day. Leave empty for no end.
				</p>
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor={`${idPrefix}-sponsor`}>Sponsor</Label>
				<Select
					value={value.sponsorUserId || NO_SPONSOR}
					onValueChange={(sponsorUserId) =>
						onChange({
							...value,
							sponsorUserId: sponsorUserId === NO_SPONSOR ? "" : sponsorUserId,
						})
					}
				>
					<SelectTrigger id={`${idPrefix}-sponsor`}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={NO_SPONSOR}>No sponsor</SelectItem>
						{sponsors.map((m) => (
							<SelectItem key={m.userId} value={m.userId}>
								{m.user.name || m.user.email}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<p className="text-xs text-muted-foreground">
					Gets the reminder three days before the end date.
				</p>
			</div>
			<div className="flex flex-col gap-1.5 sm:col-span-2">
				<Label htmlFor={`${idPrefix}-note`}>Note</Label>
				<Input
					id={`${idPrefix}-note`}
					maxLength={300}
					placeholder="Contractor for the checkout redesign"
					value={value.note}
					onChange={(event) => onChange({ ...value, note: event.target.value })}
				/>
			</div>
		</div>
	);
};

export const toExternalInput = (fields: ExternalFields) => ({
	expiresAt: endOfDay(fields.expiresAt),
	sponsorUserId: fields.sponsorUserId || null,
	note: fields.note.trim() || null,
});

/** Marks a member external, or changes an external member's end date, sponsor and note. */
export const ExternalDialog = ({
	memberId,
	userId,
	label,
	current,
	onSaved,
	children,
}: {
	memberId: string;
	userId: string;
	label: string;
	current: {
		expiresAt: Date | string | null;
		sponsorUserId: string | null;
		note: string | null;
	} | null;
	onSaved: () => Promise<unknown>;
	children: ReactNode;
}) => {
	const [open, setOpen] = useState(false);
	const save = api.access.members.setExternal.useMutation();
	const [fields, setFields] = useState<ExternalFields>({
		expiresAt: defaultEndDate(),
		sponsorUserId: "",
		note: "",
	});

	useEffect(() => {
		if (!open) return;
		setFields({
			expiresAt: current
				? current.expiresAt
					? format(new Date(current.expiresAt), "yyyy-MM-dd")
					: ""
				: defaultEndDate(),
			sponsorUserId: current?.sponsorUserId ?? "",
			note: current?.note ?? "",
		});
	}, [open, current]);

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{current ? `${label}'s external access` : `Make ${label} external`}
					</DialogTitle>
					<DialogDescription>
						External members only reach the projects and environments granted to
						them, whatever their role, and can't be admins.
					</DialogDescription>
				</DialogHeader>
				<ExternalFieldsForm
					value={fields}
					onChange={setFields}
					excludeUserId={userId}
					idPrefix={`external-${memberId}`}
				/>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({ memberId, ...toExternalInput(fields) })
								.then(async () => {
									await onSaved();
									toast.success(
										current ? "External access updated" : "Marked external",
									);
									setOpen(false);
								})
								.catch((error: Error) => toast.error(error.message));
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
