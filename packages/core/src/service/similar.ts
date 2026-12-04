/** Tag governance helpers (api-and-agent.md「标签治理」, ADR-103): single source of truth in @bowerbird/schema. */
export {
  compactTag, findSimilarTagPairs, levenshtein, similarTags, similarity, tagFieldHint, tagSimilarityScore,
  type SimilarTagPair, type TagFieldHintKind
} from '@bowerbird/schema'
