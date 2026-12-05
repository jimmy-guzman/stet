import { Copy, Eye, FileDiff, Search } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { siteUrl } from "@/lib/site";

import { InstallCommand } from "./install-command";

const features = [
  {
    icon: Eye,
    title: "Watch an agent work",
    body: "The tree and the diff update as the agent edits and commits. A fading dot marks the newest change, and the worktree picker puts the busiest worktree first.",
  },
  {
    icon: FileDiff,
    title: "Read the changes",
    body: "Changed files open as diffs with the changed words marked. Compare against any scope or commit, fold code, and preview images.",
  },
  {
    icon: Search,
    title: "Find your way",
    body: "Open any file by name, find text in it, search the whole repository, and go back to where you were.",
  },
  {
    icon: Copy,
    title: "Point the agent at code",
    body: "Copy a selection or a path:line reference, then paste it into the agent conversation. Open the file in your editor.",
  },
];

export default function Page() {
  return (
    <main className="flex flex-1 flex-col">
      <section className="mx-auto flex w-full max-w-5xl flex-col items-center gap-8 px-4 pt-20 pb-16 text-center sm:pt-28">
        <p className="text-fd-primary font-mono text-sm">
          read-only companion TUI
        </p>
        <h1 className="max-w-3xl font-mono text-4xl leading-tight font-bold tracking-tight text-balance sm:text-6xl">
          See what your agent changes, and read the code around it
        </h1>
        <p className="text-fd-muted-foreground max-w-2xl text-lg text-balance">
          Run an agent in one terminal pane and stet in the next. Watch the
          changes land live, and read any file in the repository without opening
          an editor.
        </p>
        <InstallCommand command={`curl -fsSL ${siteUrl}/install | bash`} />
        <p className="text-fd-muted-foreground max-w-xl text-sm text-balance">
          Run <code className="text-fd-foreground font-mono">stet</code> in the
          folder that your agent works in. The tree opens beside the viewer.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/docs"
            className="bg-fd-primary text-fd-primary-foreground rounded-lg px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90"
          >
            Get started
          </Link>
          <a
            href="https://github.com/jimmy-guzman/stet"
            className="border-fd-border hover:bg-fd-accent rounded-lg border px-5 py-2.5 text-sm font-medium transition-colors"
          >
            View on GitHub
          </a>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 pb-16">
        <Image
          src="/screenshots/stet.png"
          alt="stet showing the repository tree beside a diff of a changed file"
          width={2560}
          height={1520}
          priority
          sizes="(max-width: 1152px) 100vw, 1152px"
          className="border-fd-border h-auto w-full rounded-xl border shadow-2xl shadow-black/20"
        />
      </section>

      <section className="border-fd-border bg-fd-border mx-auto grid w-full max-w-6xl grid-cols-1 gap-px overflow-hidden rounded-xl border px-0 sm:grid-cols-2">
        {features.map((feature) => (
          <div
            key={feature.title}
            className="bg-fd-background hover:bg-fd-muted flex flex-col gap-3 p-6 transition-colors"
          >
            <feature.icon className="text-fd-primary size-5" />
            <h2 className="font-mono text-base font-semibold">
              {feature.title}
            </h2>
            <p className="text-fd-muted-foreground text-sm">{feature.body}</p>
          </div>
        ))}
      </section>

      <section className="mx-auto w-full max-w-3xl px-4 py-20 text-center">
        <h2 className="font-mono text-2xl font-bold tracking-tight">
          A read-only view
        </h2>
        <p className="text-fd-muted-foreground mx-auto mt-4 max-w-xl text-balance">
          stet reads the repository and shows it. It does not write files, send
          messages to the agent, or keep a database. You decide what to tell the
          agent and whether to keep its changes.
        </p>
        <p className="text-fd-muted-foreground mx-auto mt-6 max-w-xl font-mono text-sm text-balance">
          The name comes from the proofreader&apos;s mark for &quot;let it
          stand&quot;: strike a word out, add dots beneath, and it stays.
        </p>
        <div className="mt-8">
          <Link
            href="/docs"
            className="bg-fd-primary text-fd-primary-foreground rounded-lg px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90"
          >
            Read the docs
          </Link>
        </div>
      </section>
    </main>
  );
}
