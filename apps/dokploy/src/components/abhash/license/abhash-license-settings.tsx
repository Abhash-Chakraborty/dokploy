import { Bento, Tile } from "~/components/shared/layout";
import { Markdown } from "~/components/shared/markdown";
import { PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";

// The personal license text (LICENSE_ABHASH_PERSONAL.md) rendered inline so it
// ships with the bundle without a server read. Keep in sync with that file.
const LICENSE_MD = `# Abhash Personal Additions License

Copyright (c) Abhash Chakraborty.

This license applies only to source files intentionally placed under Abhash-owned paths such as:

- \`apps/dokploy/src/components/abhash\`
- \`apps/dokploy/server/api/routers/abhash\`
- \`packages/server/src/services/abhash\`

Abhash Chakraborty may use, modify, run, copy, and archive these additions for personal self-hosted deployments.

No permission is granted to sell, sublicense, repackage, host as a paid service, or distribute these Abhash-owned additions as a commercial Dokploy replacement without separate written permission from Abhash Chakraborty.

This license does not relicense upstream Dokploy source code, Dokploy proprietary source-available files, Apache-2.0 files, dependency code, or any third-party material. Those files remain under their own licenses.
`;

// The original upstream Dokploy license (LICENSE.MD) shown at the bottom for
// reference. Keep in sync with that file.
const ORIGINAL_LICENSE_MD = `Copyright 2026-present Dokploy Technology, Inc.

Portions of this software are licensed as follows:

- All content that resides under a "/proprietary" directory of this repository, if that directory exists, is licensed under the license defined in "LICENSE_PROPRIETARY".
- Content outside of the above mentioned directories or restrictions above is available under the "Apache License 2.0" license as defined below.

## Apache License 2.0

Copyright 2026-present Dokploy Technology, Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
`;

// Section titles already name each license, so the markdown's own top heading
// is dropped instead of showing a second, larger title.
const withoutTitle = (markdown: string) => markdown.replace(/^# .*\n+/, "");

const PROSE =
	"prose prose-sm dark:prose-invert max-w-none prose-headings:text-base prose-headings:font-semibold prose-headings:tracking-tight prose-p:text-muted-foreground prose-li:text-muted-foreground prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:before:content-none prose-code:after:content-none";

export function AbhashLicenseSettings() {
	return (
		<>
			<PageHeader
				title="License"
				description="The license for this fork's additions, and the upstream Dokploy license it builds on."
			/>
			<Bento>
				<Tile
					span={6}
					title={
						<span className="flex items-center gap-2">
							Abhash personal license
							<Badge variant="green">Active</Badge>
						</span>
					}
				>
					<article className={PROSE}>
						<Markdown>{withoutTitle(LICENSE_MD)}</Markdown>
					</article>
				</Tile>
				<Tile
					span={6}
					title={
						<span className="flex items-center gap-2">
							Original Dokploy license
							<Badge variant="secondary">Upstream</Badge>
						</span>
					}
				>
					<article className={PROSE}>
						<Markdown>{ORIGINAL_LICENSE_MD}</Markdown>
					</article>
				</Tile>
			</Bento>
		</>
	);
}
