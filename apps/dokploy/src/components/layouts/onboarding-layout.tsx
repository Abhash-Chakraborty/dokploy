import { Link } from "@tanstack/react-router";
import type React from "react";
import { cn } from "~/lib/utils";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";
import { GithubIcon } from "../icons/data-tools-icons";
import { Logo } from "../shared/logo";
import { Button } from "../ui/button";

interface Props {
	children: React.ReactNode;
	/** Overrides the default quote in the left panel (desktop only). */
	leftPanel?: React.ReactNode;
}
export const OnboardingLayout = ({ children, leftPanel }: Props) => {
	const { config: whitelabeling } = useWhitelabelingPublic();
	const appName = whitelabeling?.appName || "Dokploy";
	const appDescription =
		whitelabeling?.appDescription ||
		"\u201CThe Open Source alternative to Netlify, Vercel, Heroku.\u201D";
	const logoUrl =
		whitelabeling?.loginLogoUrl || whitelabeling?.logoUrl || undefined;
	const hideCommunity = !!whitelabeling?.hideCommunityLinks;
	const panelLink = whitelabeling?.loginLinkUrl
		? {
				href: whitelabeling.loginLinkUrl,
				label: whitelabeling.loginLinkLabel || "Learn more",
			}
		: hideCommunity
			? null
			: {
					href: "https://github.com/Abhash-Chakraborty/dokploy",
					label: whitelabeling?.loginLinkLabel || "View the repository",
				};
	const logoLightUrl =
		whitelabeling?.loginLogoLightUrl ||
		whitelabeling?.logoLightUrl ||
		undefined;

	return (
		<div className="grid min-h-svh w-full lg:grid-cols-2">
			<div className="relative hidden flex-col justify-end p-10 text-primary lg:flex dark:border-r">
				<div className="absolute inset-0 bg-muted" />
				<div
					className={cn(
						"absolute inset-0 opacity-60",
						whitelabeling?.hideLoginGradient && "hidden",
					)}
					style={{
						backgroundImage:
							"radial-gradient(at 20% 20%, rgba(0,124,240,0.25) 0px, transparent 50%), radial-gradient(at 80% 0%, rgba(121,40,202,0.25) 0px, transparent 50%), radial-gradient(at 80% 80%, rgba(255,0,128,0.20) 0px, transparent 50%), radial-gradient(at 0% 80%, rgba(80,227,194,0.25) 0px, transparent 50%)",
					}}
				/>
				<div className="relative z-20 flex max-w-md flex-col gap-3">
					{leftPanel ?? (
						<>
							<blockquote>
								<p className="text-lg leading-7 text-primary">
									{appDescription}
								</p>
							</blockquote>
							{panelLink && (
								<a
									href={panelLink.href}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex w-fit items-center gap-2 text-[13px] text-muted-foreground hover:text-primary"
								>
									{!whitelabeling?.loginLinkUrl && (
										<GithubIcon className="size-4" />
									)}
									{panelLink.label}
								</a>
							)}
						</>
					)}
				</div>
			</div>
			<div className="flex min-h-svh flex-col px-6 sm:px-10">
				<div className="flex flex-1 items-center justify-center py-12">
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
						<div className="flex flex-col gap-6">{children}</div>
					</div>
				</div>
				<div
					className={cn(
						"mx-auto flex w-full max-w-sm items-center gap-1 pb-6 text-muted-foreground",
						hideCommunity && "hidden",
					)}
				>
					<Button variant="ghost" size="icon-sm" asChild>
						<a
							href="https://github.com/Abhash-Chakraborty/dokploy"
							target="_blank"
							rel="noopener noreferrer"
							aria-label="GitHub"
						>
							<GithubIcon className="size-4" />
						</a>
					</Button>
				</div>
			</div>
		</div>
	);
};

export const AuthHeading = ({
	title,
	description,
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
}) => (
	<div className="flex flex-col gap-1">
		<h1 className="text-2xl leading-8 font-semibold tracking-tight">{title}</h1>
		{description && (
			<p className="text-[13px] text-muted-foreground">{description}</p>
		)}
	</div>
);

/** The row of secondary links under an auth form ("Forgot password?", "Sign in"). */
export const AuthLinks = ({ children }: { children: React.ReactNode }) => (
	<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground [&_a]:underline-offset-4 [&_a:hover]:text-foreground [&_a:hover]:underline [&_button:hover]:text-foreground [&_button:hover]:underline [&_button]:underline-offset-4">
		{children}
	</div>
);
