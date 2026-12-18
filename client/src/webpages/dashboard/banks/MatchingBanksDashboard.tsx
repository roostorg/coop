import {
  GQLUserPermission,
  useGQLHmaConfigurationQuery,
  useGQLPermissionsQuery,
} from '@/graphql/generated';
import { userHasPermissions } from '@/routing/permissions';
import { Hash, Type, Globe as World2 } from 'lucide-react';
import { useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { useSearchParams } from 'react-router';

import CoopButton from '../components/CoopButton';
import DashboardHeader from '../components/DashboardHeader';
import TabBar from '../components/TabBar';
import FullScreenLoading from '@/components/common/FullScreenLoading';

import HashBanksDashboard from './hash/HashBanksDashboard';
import LocationBanksDashboard from './location/LocationBanksDashboard';
import TextBanksDashboard from './text/TextBanksDashboard';

const bankTabs = [
  { value: 'HASH', label: 'Hash Banks', icon: <Hash /> },
  { value: 'TEXT', label: 'Text Banks', icon: <Type /> },
  { value: 'LOCATION', label: 'Location Banks', icon: <World2 /> },
] as const;

export default function MatchingBanksDashboard() {
  const [searchParams] = useSearchParams();
  const [requestedTab, setRequestedTab] = useState(searchParams.get('kind'));
  const hma = useGQLHmaConfigurationQuery();
  const { data } = useGQLPermissionsQuery();
  const canEditBanks = userHasPermissions(data?.me?.permissions, [
    GQLUserPermission.MutateLiveRules,
  ]);
  const tabs = bankTabs.filter(
    (tab) => tab.value !== 'HASH' || hma.data?.isHmaConfigured,
  );
  const selectedTab =
    tabs.find((tab) => tab.value === requestedTab)?.value ?? 'TEXT';

  if (requestedTab === 'HASH' && hma.loading) {
    return <FullScreenLoading />;
  }
  if (requestedTab === 'HASH' && hma.error) {
    throw hma.error;
  }

  const createButton = (
    <CoopButton
      title={
        selectedTab === 'TEXT'
          ? `Create Text Bank`
          : selectedTab === 'LOCATION'
            ? `Create Location Bank`
            : `Create Hash Bank`
      }
      destination={`form/${
        selectedTab === 'TEXT'
          ? 'text'
          : selectedTab === 'LOCATION'
            ? 'location'
            : 'hash'
      }`}
      disabled={!canEditBanks}
      disabledTooltipTitle="To create Matching Banks, ask your organization's admin to upgrade your role to Rules Manager or Admin."
      disabledTooltipPlacement="bottomRight"
    />
  );

  return (
    <div className="flex flex-col">
      <Helmet>
        <title>Matching Banks</title>
      </Helmet>
      <DashboardHeader
        title="Matching Banks"
        subtitle="Matching banks are sets of values that you can reference in your rules. If you want to reuse the same set of values across multiple rules, you can create a bank holding all those values, and then easily reference that bank in your rules."
        rightComponent={createButton}
      />
      <TabBar
        tabs={tabs}
        initialSelectedTab={selectedTab}
        onTabClick={setRequestedTab}
        currentSelectedTab={selectedTab}
      />
      {selectedTab === 'HASH' ? (
        <HashBanksDashboard />
      ) : selectedTab === 'TEXT' ? (
        <TextBanksDashboard />
      ) : (
        <LocationBanksDashboard />
      )}
    </div>
  );
}
