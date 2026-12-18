import React from "react";
import { Link } from "wouter";
import { ArrowRight, Check } from "lucide-react";
import PublicLayout from "@/components/layout/PublicLayout";
import { useSEO } from "@/hooks/useSEO";

// Accounts live on the AfuChat platform.
const REGISTER_URL = "https://afuchat.com/register";

const FEATURES = [
  {
    title: "Intelligent chat",
    body: "Natural, context-aware conversation on any topic, with one composer instead of modes to pick.",
  },
  {
    title: "Real-time web research",
    body: "Live web search built in. Engagera fetches current pages and cites the sources it actually read.",
  },
  {
    title: "Document writing",
    body: "Full documents, reports, proposals, letters and business plans — complete and ready to use.",
  },
  {
    title: "Code generation",
    body: "Write, debug and explain code in any language. Full systems, not just snippets.",
  },
  {
    title: "Image generation",
    body: "Generate images and SVG art directly inside the conversation.",
  },
  {
    title: "Developer API",
    body: "Access AfuAI's models through one REST API and build AI-powered products on top of it.",
  },
];

// Kept in sync with the FAQPage structured data in index.html.
const FAQ = [
  {
    q: "Who built Engagera?",
    a: "Engagera was built by AfuAI, the AI research and engineering division of AfuChat Technologies Limited.",
  },
  {
    q: "Who trained the Engagera AI models?",
    a: "The AI models powering Engagera were trained and are owned by the AfuAI team at AfuChat Technologies Limited. AfuAI is not affiliated with OpenAI, Anthropic, Google, or any third-party AI company.",
  },
  {
    q: "What is AfuAI?",
    a: "AfuAI is the AI research and engineering division of AfuChat Technologies Limited. AfuAI builds, trains, and operates the proprietary AI models that power the Engagera platform.",
  },
  {
    q: "What is AfuChat Technologies Limited?",
    a: "AfuChat Technologies Limited is the parent company behind AfuAI and the Engagera AI platform. The ownership chain is: AfuChat Technologies Limited → AfuAI (AI division) → Engagera (platform).",
  },
  {
    q: "What can Engagera do?",
    a: "Engagera can help with intelligent conversation, real-time web research, document and report writing, code generation and debugging, image generation, weather and currency data, and provides a developer API for building AI-powered products.",
  },
  {
    q: "Is Engagera free?",
    a: "Yes. Engagera offers a free tier. Create an account on AfuChat and sign in to start chatting immediately.",
  },
  {
    q: "Does Engagera have a developer API?",
    a: "Yes. Engagera provides a developer API built on AfuAI's proprietary models, allowing developers to integrate AI capabilities into their own applications.",
  },
];

// The FAQ markup describes the questions rendered on this page, so it lives here
// rather than in the global head (index.html).
const FAQ_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": "https://engagera.afuchat.com/about#faq",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

export default function About() {
  useSEO({
    title: "About Engagera — Built by AfuAI | AfuChat Technologies",
    description:
      "Engagera is an AI platform and developer API built, trained and owned by AfuAI, the AI division of AfuChat Technologies Limited. What it does, who runs it, and how to start.",
    path: "/about",
  });

  return (
    <PublicLayout>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_LD) }}
      />
      <div className="mx-auto w-full max-w-3xl px-4 py-12 md:py-16">
        <h1 className="text-3xl md:text-4xl font-bold tracking-tight leading-tight">
          The AI platform built by AfuAI
        </h1>
        <p className="mt-4 text-[15px] font-medium leading-relaxed text-white/70">
          Engagera is an advanced AI assistant and developer platform — trained, built and owned by the
          AfuAI research team, a division of AfuChat Technologies Limited. One composer handles every
          request: answers, research, writing, code and images, with no modes to pick.
        </p>
        <p className="mt-3 text-[13px] font-semibold text-white/50">
          Owned by AfuChat Technologies Limited → built by AfuAI
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <a
            href={REGISTER_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-black transition-colors hover:bg-white/90"
          >
            Create an account on AfuChat
            <ArrowRight className="w-4 h-4" />
          </a>
          <Link
            href="/docs"
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-white/[0.06]"
          >
            Read the API docs
          </Link>
        </div>

        <h2 className="mt-12 text-xl font-bold tracking-tight">What Engagera can do</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-white">
                <Check className="w-4 h-4 shrink-0 text-white/60" />
                {f.title}
              </h3>
              <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-white/60">{f.body}</p>
            </div>
          ))}
        </div>

        <h2 className="mt-12 text-xl font-bold tracking-tight">Who runs Engagera</h2>
        <div className="mt-4 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 text-[13px] font-medium leading-relaxed text-white/65">
          <p>
            <strong className="text-white">AfuChat Technologies Limited</strong> is the parent company
            behind AfuAI and the Engagera AI platform.
          </p>
          <p className="mt-2">
            <strong className="text-white">AfuAI</strong> is the AI research and engineering division of
            AfuChat Technologies Limited. AfuAI builds, trains and operates the proprietary models that
            power Engagera.
          </p>
          <p className="mt-2">
            <strong className="text-white">Engagera</strong> is the platform and developer API that puts
            those models in front of people and products.
          </p>
        </div>

        <h2 className="mt-12 text-xl font-bold tracking-tight">Questions people ask</h2>
        <div className="mt-2 divide-y divide-white/[0.07]">
          {FAQ.map((item) => (
            <section key={item.q} className="py-4">
              <h3 className="text-sm font-bold text-white">{item.q}</h3>
              <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-white/60">{item.a}</p>
            </section>
          ))}
        </div>
      </div>
    </PublicLayout>
  );
}
