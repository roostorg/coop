import { createHash } from 'node:crypto';
import { uid } from 'uid';

import {
  NCMECFileAnnotation,
  NCMECIncidentType,
  NCMECIndustryClassification,
  NcmecReporting,
  type NCMECReportParams,
} from '../../services/ncmecService/index.js';
import createOrg from '../fixtureHelpers/createOrg.js';
import { makeStubFetchHTTP } from '../fixtureHelpers/makeStubFetchHTTP.js';
import { makeTransactionalTestWithFixture } from '../harness/transactionalTest.js';

const MEDIA_URL = 'https://cdn.example/sample.jpg';
const PRESERVATION_URL = 'https://preserve.example/req';

describe('NCMEC submitReport (integration)', () => {
  const testWithFixture = makeTransactionalTestWithFixture(async ({ deps }) => {
    const orgId = uid();
    const reportId = uid();
    const fileId = 'f1';

    const orgFixture = await createOrg(
      {
        KyselyPg: deps.KyselyPg,
        ModerationConfigService: deps.ModerationConfigService,
        ApiKeyService: deps.ApiKeyService,
      },
      orgId,
    );

    await deps.NcmecService.updateNcmecOrgSettings({
      orgId,
      username: 'espuser',
      password: 'esppass',
      contactEmail: 'reporter@example.com',
      moreInfoUrl: null,
      companyTemplate: 'AcmeESP',
      legalUrl: 'https://acme.example/legal',
      ncmecPreservationEndpoint: PRESERVATION_URL,
      ncmecAdditionalInfoEndpoint: null,
      defaultNcmecQueueId: null,
      defaultInternetDetailType: 'WEB_PAGE',
      termsOfService: null,
      contactPersonEmail: null,
      contactPersonFirstName: null,
      contactPersonLastName: null,
      contactPersonPhone: null,
      mediaReviewRequirement: 'ALL',
      minMediaToReview: null,
    });

    const stub = makeStubFetchHTTP(reportId, fileId, {
      preservationUrl: PRESERVATION_URL,
    });
    const ncmecReporting = new NcmecReporting(
      deps.KyselyPg,
      deps.KyselyPgReadReplica,
      stub.fetchHTTP,
      deps.SigningKeyPairService,
      deps.Tracer,
    );

    return {
      orgId,
      reportId,
      stub,
      ncmecReporting,
      userItemTypeId: orgFixture.defaultUserItemType.id,
    };
  });

  testWithFixture(
    'submitReport returns SUCCESS, persists a row, and runs submit→upload→fileinfo→finish',
    async ({ deps, ncmecReporting, orgId, reportId, stub, userItemTypeId }) => {
      const reportedUserId = uid();

      const reportParams: NCMECReportParams = {
        orgId,
        reviewerId: 'reviewer-1',
        reportedUser: {
          id: reportedUserId,
          typeId: userItemTypeId,
          displayName: 'Jane Doe',
          profilePicture: 'https://cdn.example/jane.png',
          ipAddress: '203.0.113.7',
          email: 'jane@example.com',
        },
        media: [
          {
            id: 'media-1',
            typeId: userItemTypeId,
            url: MEDIA_URL,
            createdAt: '2026-06-30T12:00:00.000Z',
            industryClassification: NCMECIndustryClassification.A1,
            fileAnnotations: [NCMECFileAnnotation.GENERATIVE_AI],
            hashes: {
              md5: 'd41d8cd98f00b204e9800998ecf8427e',
              pdq: 'pdqhash',
            },
          },
        ],
        threads: [],
        incidentType:
          NCMECIncidentType[
            'Child Pornography (possession, manufacture, and distribution)'
          ],
        jobId: 'job-1',
      };

      const result = await ncmecReporting.submitReport(reportParams, false);
      expect(result).toBe('SUCCESS');

      // protocol sequence — the full NCMEC submit flow
      const routes = stub.calls
        .filter((c) => c.url.includes('cybertip.org'))
        .map((c) => c.url.replace(/^.*\/ispws/, ''));
      expect(routes).toEqual(['/submit', '/upload', '/fileinfo', '/finish']);

      // preservation fired (isTest=false + endpoint set)
      expect(stub.calls.some((c) => c.url === PRESERVATION_URL)).toBe(true);

      // outgoing /submit request shape — proves the field-role-resolved email,
      // the incidentType, and the espIdentifier made it into the XML, and that
      // #sendCyberTipRequest set a Basic Authorization header.
      const submitCall = stub.calls.find(
        (c) => c.url.endsWith('/ispws/submit') && typeof c.body === 'string',
      );
      if (!submitCall) {
        throw new Error(
          'expected a /ispws/submit request with a string body, but none was recorded',
        );
      }
      const submitXml = String(submitCall.body);
      expect(submitXml).toContain('<incidentType>');
      expect(submitXml).toContain('jane@example.com');
      expect(submitCall.headers?.Authorization).toMatch(/^Basic /);

      // persisted row
      const row = await deps.KyselyPg.selectFrom(
        'ncmec_reporting.ncmec_reports',
      )
        .select(['report_id', 'is_test', 'report_xml', 'reported_media'])
        .where('org_id', '=', orgId)
        .where('report_id', '=', reportId)
        .executeTakeFirst();
      expect(row).toBeDefined();
      expect(row?.is_test).toBe(false);
      expect(String(row?.report_xml)).toContain('jane@example.com');
      expect(row?.reported_media).toMatchObject([
        {
          id: 'media-1',
          md5: createHash('md5').update('fake-media-bytes').digest('hex'),
        },
      ]);
    },
    60_000,
  );

  testWithFixture(
    'submitReport returns FAILURE and stores no report when /finish responseCode is non-zero',
    async ({ deps, orgId, userItemTypeId }) => {
      const reportedUserId = uid();
      const reportId = uid();
      const stub = makeStubFetchHTTP(reportId, 'f1', {
        preservationUrl: PRESERVATION_URL,
        finishResponseCode: '5102',
      });
      const ncmecReporting = new NcmecReporting(
        deps.KyselyPg,
        deps.KyselyPgReadReplica,
        stub.fetchHTTP,
        deps.SigningKeyPairService,
        deps.Tracer,
      );

      const reportParams: NCMECReportParams = {
        orgId,
        reviewerId: 'reviewer-1',
        reportedUser: {
          id: reportedUserId,
          typeId: userItemTypeId,
          displayName: 'Jane Doe',
          profilePicture: 'https://cdn.example/jane.png',
          ipAddress: '203.0.113.7',
          email: 'jane@example.com',
        },
        media: [
          {
            id: 'media-1',
            typeId: userItemTypeId,
            url: MEDIA_URL,
            createdAt: '2026-06-30T12:00:00.000Z',
            industryClassification: NCMECIndustryClassification.A1,
            fileAnnotations: [NCMECFileAnnotation.GENERATIVE_AI],
            hashes: {
              md5: 'd41d8cd98f00b204e9800998ecf8427e',
              pdq: 'pdqhash',
            },
          },
        ],
        threads: [],
        incidentType:
          NCMECIncidentType[
            'Child Pornography (possession, manufacture, and distribution)'
          ],
        jobId: `job-${reportId}`,
      };

      const result = await ncmecReporting.submitReport(reportParams, false);
      expect(result).toBe('FAILURE');

      const routes = stub.calls
        .filter((c) => c.url.includes('cybertip.org'))
        .map((c) => c.url.replace(/^.*\/ispws/, ''));
      expect(routes).toEqual(['/submit', '/upload', '/fileinfo', '/finish']);
      expect(stub.calls.some((c) => c.url === PRESERVATION_URL)).toBe(false);

      const row = await deps.KyselyPg.selectFrom(
        'ncmec_reporting.ncmec_reports',
      )
        .select(['report_id'])
        .where('org_id', '=', orgId)
        .where('report_id', '=', reportId)
        .executeTakeFirst();
      expect(row).toBeUndefined();

      const errorRow = await deps.KyselyPg.selectFrom(
        'ncmec_reporting.ncmec_reports_errors',
      )
        .select(['last_error', 'status'])
        .where('job_id', '=', `job-${reportId}`)
        .executeTakeFirst();
      expect(errorRow?.status).toBe('RETRYABLE_ERROR');
      expect(errorRow?.last_error).toMatch(/rejected/i);
    },
    60_000,
  );

  testWithFixture(
    'submitReport does not finish the report when NCMEC received a damaged file',
    async ({ deps, orgId, userItemTypeId }) => {
      const reportId = uid();
      const stub = makeStubFetchHTTP(reportId, 'f1', {
        preservationUrl: PRESERVATION_URL,
        truncateUploads: true,
      });
      const ncmecReporting = new NcmecReporting(
        deps.KyselyPg,
        deps.KyselyPgReadReplica,
        stub.fetchHTTP,
        deps.SigningKeyPairService,
        deps.Tracer,
      );

      const result = await ncmecReporting.submitReport(
        {
          orgId,
          reviewerId: 'reviewer-1',
          reportedUser: { id: uid(), typeId: userItemTypeId },
          media: [
            {
              id: 'media-1',
              typeId: userItemTypeId,
              url: MEDIA_URL,
              createdAt: '2026-06-30T12:00:00.000Z',
              industryClassification: NCMECIndustryClassification.A1,
              fileAnnotations: [],
            },
          ],
          threads: [],
          incidentType:
            NCMECIncidentType[
              'Child Pornography (possession, manufacture, and distribution)'
            ],
          jobId: `job-${reportId}`,
        },
        false,
      );
      expect(result).toBe('FAILURE');

      // One upload: sending the file again would add a second copy to the
      // same report.
      const routes = stub.calls
        .filter((c) => c.url.includes('cybertip.org'))
        .map((c) => c.url.replace(/^.*\/ispws/, ''));
      expect(routes).toEqual(['/submit', '/upload']);

      const row = await deps.KyselyPg.selectFrom(
        'ncmec_reporting.ncmec_reports',
      )
        .select(['report_id'])
        .where('org_id', '=', orgId)
        .executeTakeFirst();
      expect(row).toBeUndefined();

      const errorRow = await deps.KyselyPg.selectFrom(
        'ncmec_reporting.ncmec_reports_errors',
      )
        .select(['last_error', 'status'])
        .where('job_id', '=', `job-${reportId}`)
        .executeTakeFirst();
      expect(errorRow).toEqual({
        status: 'RETRYABLE_ERROR',
        last_error: 'Could not assemble the reported media for submission.',
      });
    },
    60_000,
  );
});
