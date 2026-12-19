import type {
  BinaryDownload,
  PublicRequestOptions,
  RequestOptions,
} from "../client-core";
import type * as C from "../models/calendar";
import { FamilyTreeTransferApiEndpoints } from "./family-tree-transfer";

const calendarId = (value: string): string => encodeURIComponent(value);

/** Account-managed and public Calendar display endpoints. */
export abstract class FamilyCalendarDisplayApiEndpoints extends FamilyTreeTransferApiEndpoints {
  async calendarDisplays(
    options?: RequestOptions,
  ): Promise<{ items: C.CalendarDisplay[] }> {
    return this.get<{ items: C.CalendarDisplay[] }>(
      "/calendar/displays",
      undefined,
      options,
    );
  }

  async calendarDisplayPairLookup(
    request: { user_code: string; policy?: C.CalendarDisplayPolicy },
    options?: RequestOptions,
  ): Promise<C.CalendarDisplayPairingDetails> {
    return this.post<
      C.CalendarDisplayPairingDetails,
      { user_code: string; policy?: C.CalendarDisplayPolicy }
    >("/calendar/displays/pairings/lookup", request, undefined, options);
  }

  /** @deprecated Prefer calendarDisplayPairLookup({user_code}). */
  async calendarDisplayPairing(
    userCode: string,
    options?: RequestOptions,
  ): Promise<C.CalendarDisplayPairingDetails> {
    return this.calendarDisplayPairLookup({ user_code: userCode }, options);
  }

  async calendarDisplayApprove(
    pairingId: C.CalendarId,
    request: {
      operation_id: string;
      expected_challenge: string;
      device_name: string;
      policy: C.CalendarDisplayPolicy;
    },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarDisplay>> {
    return this.post<C.CalendarMutation<C.CalendarDisplay>, typeof request>(
      `/calendar/displays/pairings/${calendarId(pairingId)}/approve`,
      request,
      undefined,
      options,
    );
  }

  async calendarDisplayUpdate(
    displayId: C.CalendarId,
    request: {
      operation_id: string;
      expected_version: number;
      name?: string;
      policy?: C.CalendarDisplayPolicy;
    },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarDisplay>> {
    return this.patch<C.CalendarMutation<C.CalendarDisplay>, typeof request>(
      `/calendar/displays/${calendarId(displayId)}`,
      request,
      options,
    );
  }

  async calendarDisplayRevoke(
    displayId: C.CalendarId,
    request: { operation_id: string; expected_version: number },
    options?: RequestOptions,
  ): Promise<C.CalendarMutation<C.CalendarDisplay>> {
    return this.post<C.CalendarMutation<C.CalendarDisplay>, typeof request>(
      `/calendar/displays/${calendarId(displayId)}/revoke`,
      request,
      undefined,
      options,
    );
  }

  async calendarDisplayPairStart(
    request: C.CalendarDisplayPairStartRequest,
    options?: PublicRequestOptions,
  ): Promise<C.CalendarDisplayPairStartResponse> {
    return this.postPublic<
      C.CalendarDisplayPairStartResponse,
      C.CalendarDisplayPairStartRequest
    >("/calendar/display/pair", request, options);
  }

  async calendarDisplayPairPoll(
    request: C.CalendarDisplayPairPollRequest,
    options?: PublicRequestOptions,
  ): Promise<C.CalendarDisplayPairPollResponse> {
    return this.postPublic<
      C.CalendarDisplayPairPollResponse,
      C.CalendarDisplayPairPollRequest
    >("/calendar/display/pair/poll", request, options);
  }

  async calendarDisplayPairExchange(
    request: C.CalendarDisplayPairExchangeRequest,
    options?: PublicRequestOptions,
  ): Promise<C.CalendarDisplayPairExchangeResponse> {
    return this.postPublic<
      C.CalendarDisplayPairExchangeResponse,
      C.CalendarDisplayPairExchangeRequest
    >("/calendar/display/pair/exchange", request, options);
  }

  async calendarDisplayPairQr(
    request: C.CalendarDisplayQrRequest,
    options?: PublicRequestOptions,
  ): Promise<BinaryDownload> {
    return this.postPublicBinary("/calendar/display/pair/qr", request, options);
  }

  async calendarDisplayFeed(
    request: C.CalendarDisplayFeedRequest,
    options?: PublicRequestOptions,
  ): Promise<C.CalendarDisplayFeedResponse | C.CalendarDisplayNotModified> {
    return this.postPublic<
      C.CalendarDisplayFeedResponse | C.CalendarDisplayNotModified,
      C.CalendarDisplayFeedRequest
    >("/calendar/display/feed", request, options);
  }

  async calendarDisplayUnpair(
    request: { display_id: C.CalendarId },
    options?: PublicRequestOptions,
  ): Promise<void> {
    return this.postPublicNoContent(
      "/calendar/display/unpair",
      request,
      options,
    );
  }
}
