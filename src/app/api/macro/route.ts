import { NextResponse } from "next/server";
import { fetchLiveMacro } from "@/lib/bcraMacro";

export const revalidate = 43200; // 12 horas

export async function GET() {
  const { payload, hasLiveData } = await fetchLiveMacro();

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": hasLiveData
        ? "public, s-maxage=43200, stale-while-revalidate=3600"
        : "public, s-maxage=300, stale-while-revalidate=3600",
    },
  });
}
