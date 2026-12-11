import type { ReactNode } from "react";
import { Bento } from "~/components/shared/layout";

interface Section {
	id: string;
	title: string;
	children: ReactNode;
}

export function AdvancedSections({ sections }: { sections: Section[] }) {
	return (
		<div className="flex flex-col gap-6 pt-2.5">
			<nav
				aria-label="Advanced settings sections"
				className="sticky top-0 z-10 -mx-1 flex flex-wrap gap-1 bg-background/95 px-1 py-2 backdrop-blur supports-backdrop-filter:bg-background/80"
			>
				{sections.map((section) => (
					<button
						key={section.id}
						type="button"
						className="rounded-full px-3 py-1 text-[13px] text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground hover:duration-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						onClick={() =>
							document
								.getElementById(`advanced-${section.id}`)
								?.scrollIntoView({ behavior: "smooth", block: "start" })
						}
					>
						{section.title}
					</button>
				))}
			</nav>
			{sections.map((section) => (
				<section
					key={section.id}
					id={`advanced-${section.id}`}
					aria-labelledby={`advanced-${section.id}-title`}
					className="flex scroll-mt-14 flex-col gap-3"
				>
					<h2
						id={`advanced-${section.id}-title`}
						className="text-sm font-medium text-muted-foreground"
					>
						{section.title}
					</h2>
					<Bento>{section.children}</Bento>
				</section>
			))}
		</div>
	);
}
