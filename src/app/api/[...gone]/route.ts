/**
 * The leaderboard API is gone. Pages that were open when it went still call it, and "version" makes them ask for a
 * reload instead of offering a retry that cannot work. Delete this two weeks after the release without the database.
 */
function gone(request: Request): Response {
  void request.url; // Answered per request: those pages take the Date of any answer for the time.
  return Response.json({ ok: false, error: "version" }, { status: 410, headers: { "cache-control": "no-store" } });
}

export { gone as GET, gone as POST };
