import { createRootRoute, createRoute, createRouter, Outlet, redirect } from "@tanstack/react-router";
import { MODULES } from "@quickle/shared";
import { api, ApiError } from "./lib/api";
import { meQuery, queryClient } from "./lib/query";
import { AppShell } from "./layout/AppShell";
import { AccountPage } from "./pages/AccountPage";
import { DesignSystemPage } from "./pages/DesignSystemPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { ModulePage } from "./pages/ModulePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { SetupPage } from "./pages/SetupPage";
import { TwoStepPage } from "./pages/TwoStepPage";
import { ErrorState } from "./ui";

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: ({ error }) => <ErrorState message={error instanceof Error ? error.message : undefined} onRetry={() => location.reload()} />,
});

/** Pages for people who are not signed in. Signed-in visitors go to Home. */
const publicLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: "public",
  component: Outlet,
});

async function redirectIfSignedIn() {
  const me = await queryClient.fetchQuery({ ...meQuery, queryFn: api.me, staleTime: 0 }).catch(() => null);
  if (me) throw redirect({ to: "/" });
}

const loginRoute = createRoute({
  getParentRoute: () => publicLayout,
  path: "/login",
  beforeLoad: async () => {
    const { needsSetup } = await api.setupStatus();
    if (needsSetup) throw redirect({ to: "/setup" });
    await redirectIfSignedIn();
  },
  component: LoginPage,
});

const twoStepRoute = createRoute({ getParentRoute: () => publicLayout, path: "/login/two-step", component: TwoStepPage });

const setupRoute = createRoute({
  getParentRoute: () => publicLayout,
  path: "/setup",
  beforeLoad: async () => {
    const { needsSetup } = await api.setupStatus();
    // Once the owner exists, setup is closed for good.
    if (!needsSetup) {
      await redirectIfSignedIn();
      throw redirect({ to: "/login" });
    }
  },
  component: SetupPage,
});

const forgotRoute = createRoute({ getParentRoute: () => publicLayout, path: "/forgot-password", component: ForgotPasswordPage });

/** Everything inside the app needs a signed-in session. */
const appLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async () => {
    try {
      return { me: await queryClient.ensureQueryData({ ...meQuery, queryFn: api.me }) };
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        queryClient.removeQueries({ queryKey: meQuery.queryKey });
        throw redirect({ to: "/login" });
      }
      throw error;
    }
  },
  component: AppShell,
});

const homeRoute = createRoute({ getParentRoute: () => appLayout, path: "/", component: HomePage });

const moduleRoutes = MODULES.filter((m) => m.key !== "home" && m.key !== "account").map((m) =>
  createRoute({ getParentRoute: () => appLayout, path: m.path, component: () => <ModulePage moduleKey={m.key} /> }),
);

const accountRoute = createRoute({
  getParentRoute: () => appLayout,
  path: "/account",
  validateSearch: (search: Record<string, unknown>): { tab?: "profile" | "security" | "business" | "activity" } => {
    const tab = search.tab;
    return tab === "profile" || tab === "security" || tab === "business" || tab === "activity" ? { tab } : {};
  },
  component: AccountPage,
});

const designRoute = createRoute({ getParentRoute: () => appLayout, path: "/design-system", component: DesignSystemPage });

const routeTree = rootRoute.addChildren([
  publicLayout.addChildren([loginRoute, twoStepRoute, setupRoute, forgotRoute]),
  appLayout.addChildren([homeRoute, ...moduleRoutes, accountRoute, designRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: false });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
