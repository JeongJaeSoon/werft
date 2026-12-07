/**
 * Who waits on a model call, in the order calls the provider held back go
 * again: `first` a person waits on, `second` the rest. Within one, the call
 * that waited longer goes first. Limits is told the grade, never whose call
 * it is; the rule that gives it is providerCallGrade.
 */
export type ProviderCallGrade = "first" | "second";
