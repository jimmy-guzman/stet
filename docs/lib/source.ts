import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

import { siteUrl } from "@/lib/site";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: {
      // The default output for a collection renders components through `renderToMarkdown`,
      // which names each one after its minified function (`<Component>`, `<l>`). The string
      // output keeps each component as its authored JSX.
      includeProcessedMarkdown: { output: "string" },
    },
  },
});

export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
});

/**
 * The same content addressed by its markdown endpoints rather than its pages, so `llms.txt` lists
 * absolute URLs an agent can fetch as-is instead of site-relative links into HTML.
 */
export const llmSource = loader({
  baseUrl: "/docs",
  url: (slugs) =>
    `${siteUrl}/docs${slugs.length > 0 ? `/${slugs.join("/")}` : ""}.md`,
  source: docs.toFumadocsSource(),
});
