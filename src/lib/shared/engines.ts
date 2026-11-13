export type Engine = "google_ai_overview" | "google_ai_mode" | "chatgpt" | "chatgpt_web" | "gemini" | "perplexity" | "claude";
export const ENGINES: { id: Engine; name: string; note: string }[] = [
  { id: "google_ai_overview", name: "Google AI Overview", note: "AI summary on desktop Google results (SERP API)" },
  { id: "google_ai_mode", name: "Google AI Mode", note: "Conversational Google mode; supports city-level location" },
  { id: "chatgpt", name: "ChatGPT", note: "Standard answer, no browsing" },
  { id: "chatgpt_web", name: "ChatGPT · Web Search", note: "Always searches the web first; returns citations" },
  { id: "gemini", name: "Gemini", note: "Gemini app via DataForSEO" },
  { id: "perplexity", name: "Perplexity", note: "Perplexity via DataForSEO" },
  { id: "claude", name: "Claude", note: "Anthropic Claude via DataForSEO" },
];

