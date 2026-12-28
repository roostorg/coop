import { gql } from '@apollo/client';
import compact from 'lodash/compact';
import {
  GitBranch as FlowChartAltFilled,
  Users as FriendsFilled,
  BarChart2 as GraphAlt1Filled,
  Sparkles as SparklesFilled,
} from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { Helmet } from 'react-helmet-async';
import {
  Navigate,
  Outlet,
  useLocation,
  useMatches,
  useNavigate,
} from 'react-router';

import FullScreenLoading from '../../components/common/FullScreenLoading';

import { RequireAuth } from '../../routing/auth';

import './Dashboard.css';

import useDynamicLegacyCSS from '@/hooks/useDynamicLegacyCSS';

import ErrorBoundary from '@/components/ErrorBoundary';
import Sidebar, { MenuItem } from '@/components/Sidebar';

import {
  GQLUserPermission,
  namedOperations,
  useGQLDashboardOrgQuery,
  useGQLLogoutMutation,
} from '../../graphql/generated';

gql`
  query DashboardOrg {
    myOrg {
      id
      name
      hasReportingRulesEnabled
      hasNCMECReportingEnabled
      hasAppealsEnabled
      hasHashBanksEnabled
    }
    me {
      id
      permissions
      email
    }
  }

  mutation Logout {
    logout
  }
`;

const lazyRoute =
  (importFn: () => Promise<{ default: ComponentType }>) => async () => ({
    Component: (await importFn()).default,
  });

// Redirects to `to` while preserving the current query string, so legacy
// links carrying params (e.g. ?id=…&typeId=…) don't lose them on redirect.
function RedirectPreservingSearch({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate replace to={`${to}${search}`} />;
}

export function DashboardRoutes() {
  return {
    path: 'dashboard',
    element: (
      <RequireAuth>
        <Dashboard />
      </RequireAuth>
    ),
    children: [
      // Proactive Rules
      {
        path: '',
        element: <DashboardRoot />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'overview',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./overview/Overview')),
      },
      {
        path: 'rules',
        element: <Navigate replace to="proactive" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'rules/proactive',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./rules/dashboard/RulesDashboard')),
      },
      {
        path: 'rules/proactive/info/:id',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./rules/info/RuleInfo')),
      },
      {
        path: 'rules/proactive/form/:id?',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./rules/rule_form/RuleForm')),
      },

      // Reporting Rules
      {
        path: 'rules/report',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(
          async () => import('./rules/dashboard/ReportingRulesDashboard'),
        ),
      },
      {
        path: 'rules/report/info/:id',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./rules/info/ReportingRuleInfo')),
      },
      {
        path: 'rules/report/form/:id?',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(
          async () => import('./rules/rule_form/ReportingRuleForm'),
        ),
      },
      // Matching Banks
      {
        path: 'banks',
        element: <Navigate replace to="/dashboard/rules/banks" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'rules/banks',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./banks/MatchingBanksDashboard')),
      },
      {
        path: 'banks/text',
        element: <Navigate replace to="/dashboard/rules/banks?kind=TEXT" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'banks/location',
        element: <Navigate replace to="/dashboard/rules/banks?kind=LOCATION" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'rules/banks/form/text/:id?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Text Banks Dashboard',
            buttonLinkPath: 'rules/banks',
          },
        },
        lazy: lazyRoute(async () => import('./banks/text/TextBankForm')),
      },
      {
        path: 'rules/banks/form/location/:id?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Location Banks Dashboard',
            buttonLinkPath: 'rules/banks',
          },
        },
        lazy: lazyRoute(
          async () => import('./banks/location/LocationBankForm'),
        ),
      },
      {
        path: 'rules/banks/form/hash/:id?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Hash Banks Dashboard',
            buttonLinkPath: 'rules/banks?kind=HASH',
          },
        },
        lazy: lazyRoute(async () => import('./banks/hash/HashBankForm')),
      },

      // Actions
      {
        path: 'actions',
        element: <Navigate replace to="../settings/actions" />,
        handle: { isUsingLegacyCSS: true },
      },

      // Item Types
      {
        path: 'item_types',
        element: <Navigate replace to="../settings/item_types" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'content_types',
        element: <Navigate replace to="../settings/item_types" />,
        handle: { isUsingLegacyCSS: true },
      },

      // Manual Review Tool (MRT)
      {
        path: 'manual_review',
        element: <Navigate replace to="queues" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'manual_review/queues',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(
          async () => import('./mrt/ManualReviewQueuesDashboard'),
        ),
      },
      {
        path: 'manual_review/queues/form/:id?',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./mrt/ManualReviewQueueForm')),
      },
      {
        path: 'manual_review/queues/review/:queueId/:jobId?/:lockToken?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to All Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./mrt/manual_review_job/ManualReviewJobReview'),
        ),
      },
      {
        path: 'manual_review/queues/jobs/:queueId',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to All Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./mrt/ManualReviewQueueJobsPreview'),
        ),
      },
      {
        path: 'manual_review/bulk-actioning',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./bulk_actioning/BulkActioningDashboard'),
        ),
      },
      {
        path: 'manual_review/investigation',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./investigation/InvestigationDashboard'),
        ),
      },
      {
        path: 'manual_review/ncmec_reports',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(async () => import('./ncmec/NcmecReportsDashboard')),
      },
      {
        path: 'manual_review/routing',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () =>
            import('./mrt/queue_routing/ManualReviewQueueRoutingDashboard'),
        ),
      },
      {
        path: 'manual_review/recent',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
            buttonLinkPath: 'manual_review/queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./mrt/ManualReviewRecentDecisions'),
        ),
      },
      {
        path: 'manual_review/safety',
        element: <Navigate replace to="/dashboard/account" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'manual_review/analytics',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Manual Review Queues',
          },
        },
        lazy: lazyRoute(
          async () => import('./mrt/ManualReviewAnalyticsDashboard'),
        ),
      },
      {
        path: 'settings/appeal_settings',
        element: <Navigate replace to="/dashboard/settings?tab=appeals" />,
      },

      // Redirect old Bulk Actioning Tool and Investigation paths
      {
        path: 'bulk-actioning',
        element: <Navigate replace to="../manual_review/bulk-actioning" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'investigation',
        element: (
          <RedirectPreservingSearch to="../manual_review/investigation" />
        ),
        handle: { isUsingLegacyCSS: true },
      },

      // Policies
      {
        path: 'policies',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./policies/PoliciesDashboard')),
      },
      {
        path: 'policies/form/:existingPolicyId?',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./policies/PolicyForm')),
      },
      {
        path: 'rules/user_strikes',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(
          async () => import('./userStrikes/UserStrikeDashboard'),
        ),
      },

      // Integrations
      {
        path: 'integrations',
        element: <Navigate replace to="../settings/integrations" />,
        handle: { isUsingLegacyCSS: true },
      },

      // Settings
      {
        path: 'settings',
        handle: { isUsingLegacyCSS: false },
        lazy: lazyRoute(async () => import('../settings/SettingsPage')),
      },
      {
        path: 'settings/item_types',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./item_types/ItemTypesDashboard')),
      },
      {
        path: 'settings/item_types/form/:id?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Item Types Dashboard',
          },
        },
        lazy: lazyRoute(async () => import('./item_types/ItemTypeForm')),
      },
      {
        path: 'settings/actions',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('./actions/ActionsDashboard')),
      },
      {
        path: 'settings/actions/form/:id?',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Actions Dashboard',
            buttonLinkPath: '/dashboard/actions',
          },
        },
        lazy: lazyRoute(async () => import('./actions/ActionForm')),
      },
      {
        path: 'settings/integrations',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(
          async () => import('./integrations/IntegrationsDashboard'),
        ),
      },
      {
        path: 'settings/integrations/:name',
        handle: {
          isUsingLegacyCSS: true,
          error: {
            buttonTitle: 'Back to Integrations Dashboard',
          },
        },
        lazy: lazyRoute(
          async () => import('./integrations/IntegrationConfigForm'),
        ),
      },
      {
        path: 'settings/account',
        element: <Navigate replace to="/dashboard/account" />,
        handle: { isUsingLegacyCSS: true },
      },
      {
        path: 'settings/api_auth',
        handle: { isUsingLegacyCSS: false },
        lazy: lazyRoute(
          async () => import('../settings/ApiAuthenticationSettings'),
        ),
      },
      {
        path: 'settings/org_safety_settings',
        element: <Navigate replace to="/dashboard/settings?tab=wellness" />,
      },
      {
        path: 'settings/ncmec',
        handle: { isUsingLegacyCSS: false },
        lazy: lazyRoute(async () => import('../settings/NCMECSettings')),
      },
      {
        path: 'settings/users',
        handle: { isUsingLegacyCSS: true },
        lazy: lazyRoute(async () => import('../settings/ManageUsers')),
      },
      {
        path: 'settings/sso',
        element: <Navigate replace to="/dashboard/settings?tab=sso" />,
      },
      {
        path: 'settings/organization',
        element: <Navigate replace to="/dashboard/settings?tab=organization" />,
      },
      {
        path: 'settings/deployment',
        element: (
          <Navigate replace to="/dashboard/settings?tab=partial-items" />
        ),
      },
      {
        path: 'settings/job_priorities',
        element: (
          <Navigate replace to="/dashboard/settings?tab=review-console" />
        ),
      },
      // Account
      {
        path: 'account',
        handle: { isUsingLegacyCSS: false },
        lazy: lazyRoute(async () => import('../settings/AccountSettings')),
      },
    ],
  };
}

export type RouteHandle = {
  isUsingLegacyCSS?: boolean;
  error?: {
    buttonTitle: string;
    buttonLinkPath: string;
  };
};

/**
 * Org Dashboard screen
 */
export default function Dashboard() {
  const { pathname } = useLocation();
  const { loading, error, data } = useGQLDashboardOrgQuery();
  const navigate = useNavigate();
  const [selectedMenuItem, setSelectedMenuItem] = useState<string | null>(null);

  const [logout, { client }] = useGQLLogoutMutation({
    onError: () => {},
    onCompleted: (_data) => {
      client.clearStore().then(async () => navigate('/'));
    },
    refetchQueries: [namedOperations.Query.PermissionGatedRouteLoggedInUser],
  });

  const matches = useMatches();
  const currentRouteHandle = matches[matches.length - 1]?.handle as RouteHandle;

  const isUsingLegacyCSS = matches.some(
    (match) => match.handle && (match.handle as RouteHandle).isUsingLegacyCSS,
  );

  const isCSSLoaded = useDynamicLegacyCSS(isUsingLegacyCSS);

  const permissions = data?.me?.permissions;

  const investigationAndBATItems = [
    {
      title: 'Investigation' as const,
      urlPath: 'investigation',
      requiredPermissions: [GQLUserPermission.ViewInvestigation],
    },
    {
      title: 'Bulk Actioning' as const,
      urlPath: 'bulk-actioning',
      requiredPermissions: [GQLUserPermission.ManuallyActionContent],
    },
  ];

  /**
   * All left sidebar menu items are listed here
   */
  const menuItems = [
    {
      title: 'Overview' as const,
      urlPath: 'overview',
      icon: GraphAlt1Filled,
      requiredPermissions: [GQLUserPermission.ViewMrtData],
    },
    {
      title: 'Automated Enforcement' as const,
      urlPath: 'rules',
      icon: FlowChartAltFilled,
      requiredPermissions: [GQLUserPermission.ViewRulesDashboard],
      subItems: compact([
        {
          title: 'Proactive Rules' as const,
          urlPath: 'proactive',
          requiredPermissions: [],
        },
        data?.myOrg?.hasReportingRulesEnabled
          ? {
              title: 'Report Rules' as const,
              urlPath: 'report',
              requiredPermissions: [GQLUserPermission.ViewMrt],
            }
          : null,
        {
          title: 'Matching Banks' as const,
          urlPath: 'banks',
          requiredPermissions: [GQLUserPermission.MutateNonLiveRules],
        },
        {
          title: 'User Strikes' as const,
          urlPath: 'user_strikes',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
      ]),
    },
    {
      title: 'Policies' as const,
      urlPath: 'policies',
      icon: SparklesFilled,
      requiredPermissions: [GQLUserPermission.ManagePolicies],
    },
    {
      title: 'Review Console' as const,
      urlPath: 'manual_review',
      icon: FriendsFilled,
      requiredPermissions: [GQLUserPermission.ViewMrt],
      subItems: compact([
        {
          title: 'Queues' as const,
          urlPath: 'queues',
          requiredPermissions: [],
        },
        {
          title: 'Routing' as const,
          urlPath: 'routing',
          requiredPermissions: [GQLUserPermission.EditMrtQueues],
        },
        {
          title: 'Analytics' as const,
          urlPath: 'analytics',
          requiredPermissions: [GQLUserPermission.ViewMrtData],
        },
        ...investigationAndBATItems,
        {
          title: 'Recent Decisions' as const,
          urlPath: 'recent',
          requiredPermissions: [GQLUserPermission.ViewMrtData],
        },
        data?.myOrg?.hasNCMECReportingEnabled
          ? {
              title: 'NCMEC Reports' as const,
              urlPath: 'ncmec_reports',
              requiredPermissions: [GQLUserPermission.ViewChildSafetyData],
            }
          : null,
      ]),
    },
  ] satisfies MenuItem[];

  const settingsMenuItems = [
    {
      title: 'Settings' as const,
      urlPath: 'settings',
      requiredPermissions: [],
      subItems: compact([
        {
          title: 'Item Types' as const,
          urlPath: 'item_types',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
        {
          title: 'Actions' as const,
          urlPath: 'actions',
          requiredPermissions: [GQLUserPermission.MutateNonLiveRules],
        },
        {
          title: 'API Keys' as const,
          urlPath: 'api_auth',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
        {
          title: 'Integrations' as const,
          urlPath: 'integrations',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
        {
          title: 'Users' as const,
          urlPath: 'users',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
        {
          title: 'Settings' as const,
          urlPath: '',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
        {
          title: 'NCMEC Settings' as const,
          urlPath: 'ncmec',
          requiredPermissions: [GQLUserPermission.ManageOrg],
        },
      ]),
    },
  ] satisfies MenuItem[];

  // Whenever the URL 'pathname' changes, we want to update the
  // selectedMenuItem. For example, if someone loads the path
  // /dashboard/manual_review/queues, we want the "Queues" menu item under the
  // "Manual Review" menu item to be selected (i.e. highlighted). So we have to
  // traverse the menuItems object to figure out which item should be selected
  // based on the pathname.
  useEffect(() => {
    const pathParts = pathname.split('/');
    // The type assertion makes `items = item.subItems;` below work
    let items: MenuItem[] = [...menuItems, ...settingsMenuItems];
    // Start at i = 2 because pathParts[0] will always be "" and pathParts[1]
    // will always be "dashboard" since the route is /dashboard/..., but we
    // check that pathParts.length >= 2 just in case.
    if (pathParts.length < 2) {
      return;
    }

    for (let i = 2; i < pathParts.length; i++) {
      const part = pathParts[i];
      const item = items.find((item) => item.urlPath === part);
      if (item == null) {
        return;
      }
      if (item.subItems) {
        if (i === pathParts.length - 1) {
          setSelectedMenuItem(item.title);
        } else {
          items = item.subItems;
        }
      } else {
        setSelectedMenuItem(item.title);
      }
    }
  }, [menuItems, pathname, settingsMenuItems]);

  if (error) {
    throw error;
  }
  if (loading) {
    return <FullScreenLoading />;
  }

  return (
    <div
      className={`flex w-full h-screen${isUsingLegacyCSS ? '' : ' bg-slate-50'}`}
    >
      <Helmet>
        <title>Home</title>
      </Helmet>
      <Sidebar
        menuItems={menuItems}
        settingsMenuItems={settingsMenuItems}
        selectedMenuItem={selectedMenuItem}
        setSelectedMenuItem={setSelectedMenuItem}
        permissions={permissions}
        logout={async () => logout()}
      />
      {isUsingLegacyCSS ? (
        <>
          <div className="w-px h-full bg-[#e5e7eb]" />
          <div className="flex justify-center w-full px-12 py-8 overflow-auto">
            <ErrorBoundary
              key={pathname}
              containedInLayout
              buttonTitle={
                currentRouteHandle?.error?.buttonTitle ?? 'Return to dashboard'
              }
              buttonLinkPath={
                currentRouteHandle?.error?.buttonLinkPath
                  ? `/dashboard/${currentRouteHandle.error.buttonLinkPath}`
                  : '/dashboard'
              }
            >
              {/* min-w-0 lets descendants' overflow-x-auto scroll instead of
                  the whole page when content is wider than the viewport. */}
              <div className="w-full max-w-[1800px] min-w-0">
                {isCSSLoaded ? <Outlet /> : <FullScreenLoading />}
              </div>
            </ErrorBoundary>
          </div>
        </>
      ) : (
        <main className="flex flex-col flex-grow overflow-auto min-h-0">
          <div className="p-10">
            <ErrorBoundary
              key={pathname}
              containedInLayout
              buttonTitle={currentRouteHandle?.error?.buttonTitle}
              buttonLinkPath={currentRouteHandle?.error?.buttonLinkPath}
            >
              <div className="w-full max-w-[1800px] min-w-0">
                <Outlet />
              </div>
            </ErrorBoundary>
          </div>
        </main>
      )}
    </div>
  );
}

export function DashboardRoot() {
  const { loading, error, data } = useGQLDashboardOrgQuery();

  if (error) {
    return <Navigate replace to="../" />;
  }
  if (loading) {
    return <FullScreenLoading />;
  }

  return <Navigate replace to={landingPath(data?.me?.permissions)} />;
}

/**
 * Where /dashboard sends the user: Overview for roles that see review data,
 * the review Queues for roles that can see queues without it, Proactive Rules
 * for rule roles without review access, and otherwise the Account page, which
 * every role can open.
 */
function landingPath(permissions: readonly GQLUserPermission[] | undefined) {
  if (
    permissions == null ||
    permissions.includes(GQLUserPermission.ViewMrtData)
  ) {
    return 'overview';
  }
  // The server shows every queue to EDIT_MRT_QUEUES even without VIEW_MRT.
  if (
    permissions.includes(GQLUserPermission.ViewMrt) ||
    permissions.includes(GQLUserPermission.EditMrtQueues)
  ) {
    return 'manual_review/queues';
  }
  if (permissions.includes(GQLUserPermission.ViewRulesDashboard)) {
    return 'rules/proactive';
  }
  return 'account';
}
