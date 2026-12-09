from __future__ import annotations


class PublicTransportError(Exception):
    """Base error for a deliberately constrained public-network request."""


class PublicUrlPolicyError(PublicTransportError):
    pass


class PublicTransportTimeoutError(PublicTransportError):
    pass


class PublicTransportCapacityError(PublicTransportError):
    pass


class PublicDnsResolutionLimitError(PublicTransportError):
    pass


class PublicResponseTooLargeError(PublicTransportError):
    pass


class PublicRedirectError(PublicTransportError):
    pass


class PublicHttpResponseError(PublicTransportError):
    pass
