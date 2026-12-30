import { createHash } from 'node:crypto';
import { FormData, Headers } from 'undici';

import {
  type CoopRequestQuery,
  type CoopResponse,
  type FetchHTTP,
  type HandleResponseBody,
} from '../../services/networkingService/index.js';

/** Shape of one recorded outgoing fetchHTTP call. */
export type RecordedFetchHTTPCall = {
  url: string;
  method: string;
  body: unknown;
  headers?: Record<string, string | ReadonlyArray<string>>;
};

/** Reads the `file` part of an upload, as NCMEC would. */
async function readUploadedFile(body: unknown): Promise<Buffer> {
  // Media is sent as a stream, message transcripts as a FormData.
  const form = body as FormData | { file: { data: ReadableStream } };
  const file = form instanceof FormData ? form.get('file') : form.file.data;
  return Buffer.from(await new Response(file as BodyInit).arrayBuffer());
}

/** Records every outgoing fetchHTTP call and returns canned CyberTip
 * responses. */
export function makeStubFetchHTTP(
  reportId: string,
  fileId: string,
  opts: {
    preservationUrl?: string;
    finishResponseCode?: string;
    additionalInfo?: { url: string; body: unknown };
    /** Answer uploads with the MD5 of a cut-off file, as NCMEC would if only
     * part of it had arrived. */
    truncateUploads?: boolean;
  } = {},
): {
  fetchHTTP: FetchHTTP;
  calls: RecordedFetchHTTPCall[];
} {
  const calls: RecordedFetchHTTPCall[] = [];
  const preservationUrl = opts.preservationUrl;
  const ok = <T extends HandleResponseBody>(body: unknown): CoopResponse<T> =>
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the stub returns a canned body through a slot typed by the caller's T.
    ({
      status: 200,
      ok: true,
      headers: new Headers(),
      body,
    }) as CoopResponse<T>;
  const fetchHTTP: FetchHTTP = async <T extends HandleResponseBody>(
    query: CoopRequestQuery<T>,
  ): Promise<CoopResponse<T>> => {
    const { url, method, body, headers } = query;
    // eslint-disable-next-line functional/immutable-data -- request recorder mutates by design
    calls.push({ url, method, body, headers });

    // media download for #upload
    if (method === 'get') {
      const stream = new ReadableStream({
        start(ctr) {
          ctr.enqueue(new TextEncoder().encode('fake-media-bytes'));
          ctr.close();
        },
      });
      return ok<T>(stream);
    }
    // NCMEC CyberTip protocol. /submit, /upload, and /fileinfo use
    // `reportResponse` and return responseCode 0. /finish uses
    // `reportDoneResponse` and defaults to 0 unless finishResponseCode is set.
    if (
      url.endsWith('/ispws/submit') ||
      url.endsWith('/ispws/upload') ||
      url.endsWith('/ispws/fileinfo')
    ) {
      const isSubmit = url.endsWith('/ispws/submit');
      const isUpload = url.endsWith('/ispws/upload');
      const received = isUpload ? await readUploadedFile(body) : undefined;
      return ok<T>({
        reportResponse: {
          responseCode: { _text: '0' },
          ...(isSubmit ? { reportId: { _text: reportId } } : {}),
          ...(received
            ? {
                fileId: { _text: fileId },
                hash: {
                  _text: createHash('md5')
                    .update(
                      opts.truncateUploads ? received.subarray(1) : received,
                    )
                    .digest('hex'),
                },
              }
            : {}),
        },
      });
    }
    if (url.endsWith('/ispws/finish')) {
      return ok<T>({
        reportDoneResponse: {
          responseCode: { _text: opts.finishResponseCode ?? '0' },
          reportId: { _text: reportId },
          files: [{ fileId: { _text: fileId } }],
        },
      });
    }
    if (preservationUrl != null && url === preservationUrl) {
      return ok<T>(undefined);
    }
    if (opts.additionalInfo != null && url === opts.additionalInfo.url) {
      return ok<T>(opts.additionalInfo.body);
    }
    throw new Error(`stub fetchHTTP: unexpected request ${method} ${url}`);
  };
  return { fetchHTTP, calls };
}
