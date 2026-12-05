import path from "node:path";

import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

const movedPages = {
  "panes-and-layout": "customize/layout",
  themes: "customize/themes",
  "reading-files-and-diffs": "workflow/read-the-changes",
  "search-and-navigation": "workflow/find-your-way",
  "scopes-and-worktrees": "workflow/watch-an-agent",
};

/** @type {import("next").NextConfig} */
const config = {
  reactStrictMode: true,
  turbopack: {
    root: path.join(import.meta.dirname, ".."),
  },
  redirects() {
    return [
      {
        source: "/install",
        destination:
          "https://raw.githubusercontent.com/jimmy-guzman/stet/main/install.sh",
        permanent: false,
      },
      // The suffixed forms are the `.md` links that /llms.txt published to agents.
      ...Object.entries(movedPages).flatMap(([from, to]) =>
        ["", ".md", ".mdx"].map((suffix) => ({
          source: `/docs/guides/${from}${suffix}`,
          destination: `/docs/${to}${suffix}`,
          permanent: true,
        }))
      ),
    ];
  },
};

export default withMDX(config);
