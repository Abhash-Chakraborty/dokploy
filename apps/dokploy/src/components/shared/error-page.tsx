import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Logo } from "~/components/shared/logo";
import { buttonVariants } from "~/components/ui/button";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";

interface Props {
	statusCode?: number;
}

export function ErrorPage({ statusCode }: Props) {
	const displayStatusCode = statusCode || 500;
	const { config: whitelabeling } = useWhitelabelingPublic();
	const appName = whitelabeling?.appName || "Dokploy";
	const logoUrl = whitelabeling?.logoUrl || undefined;
	const logoLightUrl = whitelabeling?.logoLightUrl || undefined;
	const errorTitle = whitelabeling?.errorPageTitle;
	const errorDescription = whitelabeling?.errorPageDescription;

	return (
		<div className="flex min-h-svh flex-col px-6 sm:px-10">
			<main
				id="content"
				className="flex flex-1 items-center justify-center py-12"
			>
				<div className="flex w-full max-w-sm flex-col gap-8">
					<Link
						to="/"
						className="flex w-fit items-center gap-2.5 text-[15px] font-semibold text-foreground"
					>
						<Logo
							className="size-8"
							logoUrl={logoUrl}
							logoLightUrl={logoLightUrl}
						/>
						{appName}
					</Link>
					<div className="flex flex-col gap-1">
						<p className="font-mono text-[13px] text-muted-foreground tabular-nums">
							Error {displayStatusCode}
						</p>
						<h1 className="text-2xl leading-8 font-semibold tracking-tight">
							{errorTitle
								? errorTitle
								: statusCode === 404
									? "We couldn't find that page"
									: "Something went wrong"}
						</h1>
						{errorDescription && (
							<p className="text-[13px] text-muted-foreground">
								{errorDescription}
							</p>
						)}
					</div>
					<Link
						to="/dashboard/home"
						className={buttonVariants({
							variant: "secondary",
							className: "w-fit",
						})}
					>
						<ArrowLeft />
						Go to the dashboard
					</Link>
				</div>
			</main>
			<footer className="mx-auto w-full max-w-sm pb-6 text-[13px] text-muted-foreground">
				{whitelabeling?.footerText ? (
					whitelabeling.footerText
				) : (
					<a
						href="https://github.com/Abhash-Chakraborty/dokploy/issues"
						target="_blank"
						rel="noreferrer"
						className="underline-offset-4 hover:text-foreground hover:underline"
					>
						Report an issue on GitHub
					</a>
				)}
			</footer>
		</div>
	);
}
