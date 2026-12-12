import { BookOpen, Braces } from "lucide-react";
import { Button } from "~/components/ui/button";

const DOCS = "https://github.com/Abhash-Chakraborty/dokploy/blob/main/docs";

export function DocsLinks({ guide }: { guide: "ci-cd" | "api" | "security" }) {
	return (
		<div className="flex flex-wrap gap-2">
			<Button variant="outline" size="sm" asChild>
				<a href={`${DOCS}/${guide}.md`} target="_blank" rel="noreferrer">
					<BookOpen className="size-4" />
					Setup guide
				</a>
			</Button>
			<Button variant="outline" size="sm" asChild>
				<a href="/swagger" target="_blank" rel="noreferrer">
					<Braces className="size-4" />
					API reference
				</a>
			</Button>
		</div>
	);
}
