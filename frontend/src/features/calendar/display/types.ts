import type {
  BinaryDownload,
  CalendarDisplayFeedRequest,
  CalendarDisplayFeedResponse,
  CalendarDisplayNotModified,
  CalendarDisplayPairExchangeRequest,
  CalendarDisplayPairExchangeResponse,
  CalendarDisplayPairPollRequest,
  CalendarDisplayPairPollResponse,
  CalendarDisplayPairStartRequest,
  CalendarDisplayPairStartResponse,
  CalendarDisplayQrRequest,
  PublicRequestOptions,
} from "@family-manager/family-api";

export type AuthorizedSnapshot = {
  feed: import("@family-manager/family-api").CalendarDisplayFeed;
  etag: string;
  authorizedAt: number;
  authorizationDeadline: number;
};

export interface CalendarDisplayClient {
  calendarDisplayPairStart(
    request: CalendarDisplayPairStartRequest,
    options?: PublicRequestOptions,
  ): Promise<CalendarDisplayPairStartResponse>;
  calendarDisplayPairPoll(
    request: CalendarDisplayPairPollRequest,
    options?: PublicRequestOptions,
  ): Promise<CalendarDisplayPairPollResponse>;
  calendarDisplayPairExchange(
    request: CalendarDisplayPairExchangeRequest,
    options?: PublicRequestOptions,
  ): Promise<CalendarDisplayPairExchangeResponse>;
  calendarDisplayPairQr(
    request: CalendarDisplayQrRequest,
    options?: PublicRequestOptions,
  ): Promise<BinaryDownload>;
  calendarDisplayFeed(
    request: CalendarDisplayFeedRequest,
    options?: PublicRequestOptions,
  ): Promise<CalendarDisplayFeedResponse | CalendarDisplayNotModified>;
  calendarDisplayUnpair(
    request: { display_id: string },
    options?: PublicRequestOptions,
  ): Promise<void>;
}

export interface WakeLockSentinelLike {
  release(): Promise<void>;
}
