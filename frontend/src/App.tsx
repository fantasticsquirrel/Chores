import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";

import { ParentDashboardPage } from "./pages/ParentDashboardPage";
import { ParentChildrenPage } from "./pages/ParentChildrenPage";
import { ParentChoresPage } from "./pages/ParentChoresPage";
import { ChoreFinancePage } from "./pages/ChoreFinancePage";
import { ChildTodayPage } from "./pages/ChildTodayPage";
import { ParentSubmissionReviewPage } from "./pages/ParentSubmissionReviewPage";
import { LoginPage } from "./pages/LoginPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { RegisterPage } from "./pages/RegisterPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";
import { AccountPage } from "./pages/AccountPage";
import { AdminDashboardPage } from "./pages/AdminDashboardPage";
import { HomeschoolPage } from "./pages/HomeschoolPage";
import {
  RecipeDetailPage,
  RecipeOrganizerPage,
} from "./pages/RecipeOrganizerPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { CalendarPage } from "./pages/CalendarPage";
import { CalendarDisplayPage } from "./pages/CalendarDisplayPage";
import { AuthProvider } from "./auth/AuthContext";
import { useAuth } from "./auth/useAuth";
import { type UserRole, apiClient } from "./api";
import { formatApiError } from "./lib/errors";
import {
  notificationLandingId,
  notificationLandingStateId,
} from "./features/notifications/calendarInbox";
import {
  getWebModuleDestination,
  hasWebModuleGuard,
  webModuleNavigationItems,
  type FamilyModuleKey,
} from "./modules/registry";
import { Button, Card, InlineNotice } from "./ui";

import { ThemePicker, ThemeProvider } from "./theme";

const OpsApp = lazy(() =>
  import("./ops/OpsApp").then(({ OpsApp }) => ({ default: OpsApp })),
);
const FamilyTreePage = lazy(() =>
  import("./pages/FamilyTreePage").then(({ FamilyTreePage }) => ({
    default: FamilyTreePage,
  })),
);

function TreeRoute() {
  return (
    <Suspense fallback={<p role="status">Opening Family Tree…</p>}>
      <FamilyTreePage />
    </Suspense>
  );
}

// Learning graphics are loaded only after entering the module, not on chore routes.
const DiscoveryLabPage = lazy(() =>
  import("./pages/DiscoveryLabPage").then((module) => ({
    default: module.DiscoveryLabPage,
  })),
);
const DiscoveryExplorationPage = lazy(() =>
  import("./pages/DiscoveryLabPage").then((module) => ({
    default: module.DiscoveryExplorationPage,
  })),
);
const DiscoveryAccessPage = lazy(() =>
  import("./pages/DiscoveryLabPage").then((module) => ({
    default: module.DiscoveryAccessPage,
  })),
);

type RouteCardProps = {
  title: string;
  description: string;
};

type NavItem = {
  to: string;
  label: string;
  roles: UserRole[];
  moduleKey?: FamilyModuleKey;
};

const navItems: NavItem[] = [
  {
    to: "/parent/dashboard",
    label: "Today",
    roles: ["PARENT_ADMIN", "PARENT"],
  },
  {
    to: "/child/today",
    label: "Child Today",
    roles: ["CHILD"],
    moduleKey: "chores",
  },
  {
    to: "/child/history",
    label: "My Money",
    roles: ["CHILD"],
    moduleKey: "chores",
  },
  ...webModuleNavigationItems.flatMap((item) =>
    item.moduleKey === "chores"
      ? [
          item,
          {
            to: "/parent/money",
            label: "Money",
            roles: ["PARENT_ADMIN", "PARENT"] as UserRole[],
            moduleKey: "chores" as FamilyModuleKey,
          },
        ]
      : [item],
  ),

  {
    to: "/account",
    label: "Account",
    roles: ["PARENT_ADMIN", "PARENT", "CHILD"],
  },
  {
    to: "/notifications",
    label: "Notifications",
    roles: ["PARENT_ADMIN", "PARENT", "CHILD"],
  },
];

function getDefaultRouteForRole(
  role: UserRole,
  moduleKeys: string[] = [],
): string {
  return role === "CHILD"
    ? moduleKeys.includes("chores")
      ? "/child/today"
      : moduleKeys.includes("calendar")
        ? "/calendar"
        : "/account"
    : "/parent/dashboard";
}

function RouteCard({ title, description }: RouteCardProps): ReactElement {
  return (
    <Card as="section">
      <h1>{title}</h1>
      <p>{description}</p>
    </Card>
  );
}

function NotFoundPage(): ReactElement {
  return (
    <RouteCard
      title="Page Not Found"
      description="The page you requested could not be found."
    />
  );
}

function ProtectedRoute(): ReactElement {
  const { status, user } = useAuth();
  const location = useLocation();
  const notificationId =
    location.pathname === "/notifications"
      ? notificationLandingId(location.search)
      : null;
  const loginState =
    notificationId === null ? undefined : { notificationId };

  if (status === "loading") {
    return (
      <RouteCard
        title="Checking Session"
        description="Verifying your session before loading this page."
      />
    );
  }

  if (status === "anonymous") {
    return <Navigate to="/login" replace state={loginState} />;
  }

  if (user === null) {
    return <Navigate to="/login" replace state={loginState} />;
  }

  return <Outlet />;
}

type PublicEntryRouteProps = {
  login: boolean;
};

function PublicEntryRoute({ login }: PublicEntryRouteProps): ReactElement {
  const { status, user, moduleKeys } = useAuth();
  const location = useLocation();
  const notificationId = notificationLandingStateId(location.state);

  if (status === "loading") {
    return (
      <RouteCard
        title="Checking Session"
        description="Verifying your session before loading this page."
      />
    );
  }

  if (status === "authenticated" && user !== null) {
    if (login && notificationId !== null) {
      return (
        <Navigate
          to="/notifications"
          replace
          state={{ notificationId }}
        />
      );
    }
    return (
      <Navigate to={getDefaultRouteForRole(user.role, moduleKeys)} replace />
    );
  }

  return login ? <LoginPage /> : <Navigate to="/login" replace />;
}

type RoleProtectedRouteProps = {
  allowedRoles: UserRole[];
};

function RoleProtectedRoute({
  allowedRoles,
}: RoleProtectedRouteProps): ReactElement {
  const { status, user, moduleKeys } = useAuth();

  if (status !== "authenticated" || user === null) {
    return <Navigate to="/login" replace />;
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <Navigate to={getDefaultRouteForRole(user.role, moduleKeys)} replace />
    );
  }

  return <Outlet />;
}

type ModuleProtectedRouteProps = {
  moduleKey: FamilyModuleKey;
  interactiveView?: boolean;
};

function ModuleProtectedRoute({
  moduleKey,
  interactiveView = false,
}: ModuleProtectedRouteProps): ReactElement {
  const { status, moduleKeys, manageableModuleKeys } = useAuth();

  if (!hasWebModuleGuard(moduleKey)) {
    throw new Error(
      `Module route ${moduleKey} is missing its web guard registration.`,
    );
  }

  if (status !== "authenticated") {
    return <Navigate to="/login" replace />;
  }

  if (!moduleKeys.includes(moduleKey)) {
    return (
      <RouteCard
        title="Module Not Available"
        description="This module is not enabled for your account. Ask a household admin to update module access."
      />
    );
  }

  // Interactive learning controls change only local simulation state, not household data.
  if (!manageableModuleKeys.includes(moduleKey) && !interactiveView) {
    return (
      <>
        <InlineNotice variant="info">
          You have view-only access. Management controls are hidden.
        </InlineNotice>
        <div className="module-read-only">
          <Outlet />
        </div>
      </>
    );
  }

  return <Outlet />;
}

function AppShell(): ReactElement {
  const navigate = useNavigate();
  const location = useLocation();
  const moreRef = useRef<HTMLDetailsElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (moreRef.current?.open) {
      moreRef.current.open = false;
      mainRef.current?.focus();
    }
  }, [location.key]);
  const { status, user, moduleKeys, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const visibleNavItems =
    status === "authenticated" && user !== null
      ? navItems.filter(
          (item) =>
            item.roles.includes(user.role) &&
            (item.moduleKey === undefined ||
              moduleKeys.includes(item.moduleKey)),
        )
      : [];

  useEffect(() => {
    if (status !== "authenticated") {
      setUnreadNotifications(0);
      return;
    }
    let active = true;
    void apiClient
      .listNotifications({ unread: 1, limit: 1 })
      .then((response) => {
        if (active) setUnreadNotifications(response.unread_count);
      })
      .catch(() => {
        if (active) setUnreadNotifications(0);
      });
    return () => {
      active = false;
    };
  }, [moduleKeys, status]);

  async function handleLogout(): Promise<void> {
    setLoggingOut(true);
    setLogoutError(null);

    try {
      await logout();
      navigate("/login", { replace: true });
    } catch (error: unknown) {
      setLogoutError(formatApiError(error));
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="app-shell">
      <div className="background-orb orb-one" />
      <div className="background-orb orb-two" />
      <header className="top-bar glass-card app-brand-bar">
        <h2>Family Manager</h2>
        {status === "authenticated" && user !== null ? (
          <div className="app-brand-session">
            <span>Signed in as {user.email}</span>
            <ThemePicker compact />
          </div>
        ) : null}
      </header>
      <div
        className={`workspace-layout${status === "authenticated" ? " workspace-layout--authenticated" : ""}`}
      >
        {status === "authenticated" ? (
          <aside className="workspace-sidebar glass-card">
            <nav aria-label="Primary" className="workspace-nav">
              {visibleNavItems.map((item, index) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `nav-chip ${index < 3 ? "mobile-primary" : "mobile-secondary"}${isActive ? " active" : ""}`
                  }
                >
                  {item.label === "Notifications" && unreadNotifications > 0
                    ? `${item.label} (${unreadNotifications})`
                    : item.label}
                </NavLink>
              ))}
              {status === "authenticated" ? (
                <Button
                  type="button"
                  className="nav-chip"
                  onClick={() => {
                    void handleLogout();
                  }}
                  disabled={loggingOut}
                >
                  {loggingOut ? "Logging Out..." : "Log Out"}
                </Button>
              ) : null}
              <details
                className="mobile-more"
                ref={moreRef}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && moreRef.current?.open) {
                    event.preventDefault();
                    moreRef.current.open = false;
                    moreRef.current.querySelector("summary")?.focus();
                  }
                }}
              >
                <summary>More</summary>
                <div className="mobile-more-panel">
                  {visibleNavItems.slice(3).map((item) => (
                    <NavLink
                      key={`mobile-${item.to}`}
                      to={item.to}
                      aria-label={`${item.label} in More menu`}
                    >
                      {item.label}
                    </NavLink>
                  ))}
                  <button
                    type="button"
                    aria-label="Log out from More menu"
                    onClick={() => {
                      void handleLogout();
                    }}
                  >
                    {loggingOut ? "Logging out..." : "Log out"}
                  </button>
                </div>
              </details>
            </nav>
          </aside>
        ) : null}
        <div className="workspace-main">
          {logoutError !== null ? (
            <InlineNotice variant="error">
              Could not sign out: {logoutError}
            </InlineNotice>
          ) : null}
          <main className="content-grid" ref={mainRef} tabIndex={-1}>
            <Outlet
              key={`${user?.household_id ?? "none"}:${user?.id ?? "none"}`}
            />
          </main>
        </div>
      </div>
    </div>
  );
}

export default function App(): ReactElement {
  const { pathname } = useLocation();
  return pathname === "/calendar/display" ? (
    <CalendarDisplayPage />
  ) : pathname === "/ops" || pathname.startsWith("/ops/") ? (
    <Suspense fallback={<p role="status">Opening operations…</p>}>
      <OpsApp />
    </Suspense>
  ) : (
    <HouseholdApp />
  );
}

function HouseholdApp(): ReactElement {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<PublicEntryRoute login={false} />} />
            <Route path="/login" element={<PublicEntryRoute login />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route element={<ProtectedRoute />}>
              <Route
                element={
                  <ModuleProtectedRoute
                    moduleKey="discovery-lab"
                    interactiveView
                  />
                }
              >
                <Route
                  path="/discovery-lab"
                  element={
                    <Suspense fallback={<p>Opening Discovery Lab…</p>}>
                      <DiscoveryLabPage />
                    </Suspense>
                  }
                />
                <Route
                  path="/discovery-lab/:explorationId"
                  element={
                    <Suspense fallback={<p>Opening Exploration…</p>}>
                      <DiscoveryExplorationPage />
                    </Suspense>
                  }
                />
                <Route
                  element={
                    <RoleProtectedRoute
                      allowedRoles={["PARENT_ADMIN", "PARENT"]}
                    />
                  }
                >
                  <Route
                    path="/discovery-lab/manage"
                    element={
                      <Suspense fallback={<p>Opening family settings…</p>}>
                        <DiscoveryAccessPage />
                      </Suspense>
                    }
                  />
                </Route>
              </Route>
              <Route path="/account" element={<AccountPage />} />
              <Route path="/account/security" element={<AccountPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route
                element={
                  <ModuleProtectedRoute moduleKey="calendar" interactiveView />
                }
              >
                <Route path="/calendar" element={<CalendarPage />} />
                <Route
                  path="/calendar/displays/pair"
                  element={<Navigate to="/calendar?display=pair" replace />}
                />
              </Route>
              <Route
                path="/chore/account/security"
                element={<Navigate to="/account/security" replace />}
              />
              <Route
                element={
                  <RoleProtectedRoute
                    allowedRoles={["PARENT_ADMIN", "PARENT"]}
                  />
                }
              >
                <Route
                  path="/parent/dashboard"
                  element={<ParentDashboardPage />}
                />
                <Route path="/family-tree" element={<TreeRoute />} />
                <Route
                  path="/family-tree/people/:personId"
                  element={<TreeRoute />}
                />
                <Route element={<ModuleProtectedRoute moduleKey="chores" />}>
                  <Route
                    path="/board"
                    element={<ParentSubmissionReviewPage />}
                  />
                  <Route
                    path={getWebModuleDestination("chores")}
                    element={<ParentChoresPage />}
                  />
                  <Route
                    path="/parent/children"
                    element={<ParentChildrenPage />}
                  />
                  <Route path="/parent/money" element={<ChoreFinancePage />} />
                </Route>
                <Route
                  element={<ModuleProtectedRoute moduleKey="homeschool" />}
                >
                  <Route
                    path={getWebModuleDestination("homeschool")}
                    element={<HomeschoolPage />}
                  />
                </Route>
                <Route
                  element={
                    <ModuleProtectedRoute moduleKey="recipes" interactiveView />
                  }
                >
                  <Route
                    path={getWebModuleDestination("recipes")}
                    element={<RecipeOrganizerPage />}
                  />
                  <Route
                    path="/recipes/:recipeId"
                    element={<RecipeDetailPage />}
                  />
                </Route>
                <Route
                  path="/parent/tags"
                  element={
                    <RouteCard
                      title="Tags Unavailable"
                      description="Tag management is not available."
                    />
                  }
                />
              </Route>
              <Route
                element={<RoleProtectedRoute allowedRoles={["PARENT_ADMIN"]} />}
              >
                <Route element={<ModuleProtectedRoute moduleKey="admin" />}>
                  <Route
                    path={getWebModuleDestination("admin")}
                    element={<AdminDashboardPage />}
                  />
                </Route>
              </Route>
              <Route element={<RoleProtectedRoute allowedRoles={["CHILD"]} />}>
                <Route element={<ModuleProtectedRoute moduleKey="chores" />}>
                  <Route path="/child/today" element={<ChildTodayPage />} />
                  <Route path="/child/history" element={<ChoreFinancePage />} />
                </Route>
                <Route
                  path="/child/calendar"
                  element={<Navigate to="/calendar" replace />}
                />
              </Route>
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </ThemeProvider>
  );
}
