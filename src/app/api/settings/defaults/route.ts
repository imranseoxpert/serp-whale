import { handler } from "@/lib/api";
import { defaults } from "@/lib/settings";
export const GET = handler(async () => defaults());
