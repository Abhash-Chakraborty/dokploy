import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

/** A backup locked with age, not the key bundle that sits beside one. */
export const isSealedBackupFile = (name?: string | null) =>
	Boolean(name?.endsWith(".age") && !name.endsWith(".keys.age"));

/**
 * Where the person restoring pastes the age secret key. It goes to the server
 * with this one request and is never saved.
 */
export const BackupKeyField = ({
	id,
	value,
	onChange,
}: {
	id: string;
	value: string;
	onChange: (value: string) => void;
}) => (
	<div className="flex flex-col gap-1.5">
		<Label htmlFor={id}>Key</Label>
		<Input
			id={id}
			type="password"
			className="font-mono text-xs"
			autoComplete="off"
			spellCheck={false}
			placeholder="AGE-SECRET-KEY-1…"
			value={value}
			onChange={(event) => onChange(event.target.value)}
		/>
		<p className="text-xs text-muted-foreground">
			This backup is encrypted. Paste the master key, or the destination's own
			key if it has one. It is used for this run only and never saved.
		</p>
	</div>
);
