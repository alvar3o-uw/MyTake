import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getShow, verifySession } from "@/lib/dal";

// Proxy gates the HTTP response. The DAL checks ownership again for the page read.
export const instant = false;

export default async function ShowPage({ params }: PageProps<"/shows/[id]">) {
  await connection();
  await verifySession();
  const { id } = await params;
  const show = await getShow(id);
  if (!show) notFound();

  return <h1>{show.header.title?.name ?? "Show"}</h1>;
}
