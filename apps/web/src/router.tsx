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
import { ContactsLayout } from "./pages/contacts/ContactsLayout";
import { ContactsListPage } from "./pages/contacts/ContactsListPage";
import { ContactProfilePage } from "./pages/contacts/ContactProfilePage";
import { PipelinesPage } from "./pages/contacts/PipelinesPage";
import { TasksPage } from "./pages/contacts/TasksPage";
import { ListsPage } from "./pages/contacts/ListsPage";
import { FieldsPage } from "./pages/contacts/FieldsPage";
import { ImportPage } from "./pages/contacts/ImportPage";
import { DuplicatesPage } from "./pages/contacts/DuplicatesPage";
import { InboxPage } from "./pages/inbox/InboxPage";
import { NumbersPage } from "./pages/inbox/NumbersPage";
import { AutomationsLayout } from "./pages/automations/AutomationsLayout";
import { CampaignsPage } from "./pages/automations/CampaignsPage";
import { CampaignEditorPage } from "./pages/automations/CampaignEditorPage";
import { CampaignDetailPage } from "./pages/automations/CampaignDetailPage";
import { SendSchedulePage } from "./pages/automations/SendSchedulePage";
import { WorkflowsPage } from "./pages/automations/WorkflowsPage";
import { WorkflowBuilderPage } from "./pages/automations/WorkflowBuilderPage";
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

const moduleRoutes = MODULES.filter((m) => m.key !== "home" && m.key !== "account" && m.key !== "contacts" && m.key !== "inbox" && m.key !== "numbers" && m.key !== "automations").map((m) =>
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

const contactsLayout = createRoute({ getParentRoute: () => appLayout, path: "/contacts", component: ContactsLayout });
const contactsIndex = createRoute({
  getParentRoute: () => contactsLayout,
  path: "/",
  validateSearch: (search: Record<string, unknown>): { listId?: string; tagId?: string; deleted?: boolean } => ({
    ...(typeof search.listId === "string" ? { listId: search.listId } : {}),
    ...(typeof search.tagId === "string" ? { tagId: search.tagId } : {}),
    ...(search.deleted === true || search.deleted === "true" ? { deleted: true } : {}),
  }),
  component: ContactsListPage,
});
const contactsRoutes = [
  contactsIndex,
  createRoute({ getParentRoute: () => contactsLayout, path: "/pipelines", component: PipelinesPage }),
  createRoute({ getParentRoute: () => contactsLayout, path: "/tasks", component: TasksPage }),
  createRoute({ getParentRoute: () => contactsLayout, path: "/lists", component: ListsPage }),
  createRoute({ getParentRoute: () => contactsLayout, path: "/fields", component: FieldsPage }),
  createRoute({ getParentRoute: () => contactsLayout, path: "/import", component: ImportPage }),
  createRoute({ getParentRoute: () => contactsLayout, path: "/duplicates", component: DuplicatesPage }),
] as const;
const contactProfile = createRoute({ getParentRoute: () => contactsLayout, path: "/$contactId", component: ContactProfilePage });

const inboxRoute = createRoute({
  getParentRoute: () => appLayout,
  path: "/inbox",
  validateSearch: (search: Record<string, unknown>): { c?: string } => (typeof search.c === "string" ? { c: search.c } : {}),
  component: InboxPage,
});
const numbersRoute = createRoute({ getParentRoute: () => appLayout, path: "/numbers", component: NumbersPage });

const automationsLayout = createRoute({ getParentRoute: () => appLayout, path: "/automations", component: AutomationsLayout });
const automationsRoutes = [
  createRoute({ getParentRoute: () => automationsLayout, path: "/", component: CampaignsPage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/schedule", component: SendSchedulePage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/campaigns/new", component: CampaignEditorPage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/campaigns/$campaignId", component: CampaignDetailPage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/campaigns/$campaignId/edit", component: CampaignEditorPage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/workflows", component: WorkflowsPage }),
  createRoute({ getParentRoute: () => automationsLayout, path: "/workflows/$workflowId", component: WorkflowBuilderPage }),
] as const;

const designRoute = createRoute({ getParentRoute: () => appLayout, path: "/design-system", component: DesignSystemPage });

const routeTree = rootRoute.addChildren([
  publicLayout.addChildren([loginRoute, twoStepRoute, setupRoute, forgotRoute]),
  appLayout.addChildren([homeRoute, ...moduleRoutes, contactsLayout.addChildren([...contactsRoutes, contactProfile]), inboxRoute, numbersRoute, automationsLayout.addChildren([...automationsRoutes]), accountRoute, designRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: false });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
