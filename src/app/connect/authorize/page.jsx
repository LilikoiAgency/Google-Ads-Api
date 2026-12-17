import { SignInButton } from "../../components/AuthActions";
import { createTicket, isRecentSignIn, parseAuthorizeRequest } from "../../../lib/mcp/oauth";
import { getAllowedSession } from "../../../lib/routeAuth";

export const dynamic = "force-dynamic";

function Card({ children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-white px-6 text-gray-900">
      <div className="w-full max-w-md rounded-xl border border-gray-200 p-8">
        <img alt="Lilikoi Agency" className="mb-6 h-10 w-10" src="/lilikoi-icon.svg" />
        {children}
      </div>
    </main>
  );
}

export default async function AuthorizePage({ searchParams }) {
  const parsed = await parseAuthorizeRequest(searchParams);
  if (!parsed.ok) {
    return (
      <Card>
        <h1 className="text-xl font-semibold">Can&apos;t connect</h1>
        <p className="mt-3 text-sm text-gray-600">{parsed.message}</p>
      </Card>
    );
  }

  const { session, email, error } = await getAllowedSession();
  if (error || !isRecentSignIn(session)) {
    return (
      <Card>
        <h1 className="text-xl font-semibold">Connect Lilikoi marketing data</h1>
        <p className="mb-6 mt-3 text-sm text-gray-600">Sign in with your Lilikoi Google account to continue.</p>
        <SignInButton callbackUrl={`/connect/authorize?${new URLSearchParams(searchParams)}`} />
      </Card>
    );
  }

  const ticket = await createTicket({ email, request: parsed.request });
  const host = new URL(parsed.request.redirectUri).host;

  return (
    <Card>
      <h1 className="text-xl font-semibold">Connect Lilikoi marketing data</h1>
      <p className="mt-3 text-sm leading-6 text-gray-600">
        Signed in as <strong className="font-medium text-gray-900">{email}</strong>. This lets the app at{" "}
        <strong className="font-medium text-gray-900">{host}</strong> read Google Ads, Google Analytics
        and Search Console data for all Lilikoi clients. It can&apos;t make changes.
      </p>
      <form action="/api/mcp-oauth/approve" className="mt-8 flex items-center gap-4" method="post">
        <input name="ticket" type="hidden" value={ticket} />
        <button
          className="rounded-lg bg-customPurple px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
          type="submit"
        >
          Allow
        </button>
        <a className="text-sm text-gray-500 hover:text-gray-900" href="/dashboard">Cancel</a>
      </form>
    </Card>
  );
}
