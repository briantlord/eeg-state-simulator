"""Recognize ANPHY measurement code from before the model files moved.

New records always store the actual source digests. Only comparisons with
saved records use these pairs of reviewed (current, archived) module hashes.
No signal preparation or scoring changed. Only the model lookup and, for
v6, the check on a previously prepared manifest changed.
"""

_REGIONAL = ("b4c376cf828bb179f33054e5f93c55839bd665bcca919e1082714bb2dd8369b0",
             "76864cb5adcb60b9386a5b1c1ccdb686aaeded217b19534e73176cae0771f9d4")
_V6 = ("1254bc94f63bc7a78a9e8376527aa467b2d44345b35df45944160e577363e243",
       "00b8cb4548452cb7e44fa9041d6f09b273a5334315af06c5a2ce6117cca0511c")
_V7 = ("c408ea9d0060664c00dc4208fd6a092e36d4cb76f700bfff5e99b0406fd4762b",
       "5754421ee961361eba91cc85963937e0b922d5a8bf65391537f837d6c81416ad")
_V8 = ("3f9b295eec852e27fc5e102590ebbaa05df59daa3856a72aa60d62df39031406",
       "b005a9e82491f6e47d7ced58672a67efaf39390636b25fa298f0570bea561bdf")


def matches_measurement(saved, current):
    """Require an exact live or complete historical identity, never a hybrid."""
    if saved == current:
        return True
    # The regional identity is top-level in v5, nested in later signatures,
    # and under 'identity' in the prepared-data manifest and development header.
    key = "spatial" if "spatial" in current else "identity" if "identity" in current else None
    spatial = current[key] if key else current
    if spatial.get("regionalSha256") != _REGIONAL[0]:
        return False
    prior = {**spatial, "regionalSha256": _REGIONAL[1]}
    archived = {**current, key: prior} if key else prior
    for field, pairs in (("preparation_sha256", (_V6,)), ("preparation_v6", (_V6,)),
                         ("preparation", (_V7, _V8))):
        if field in current:
            hashes = dict(pairs)
            if current[field] not in hashes:
                return False
            archived[field] = hashes[current[field]]
    return saved == archived
