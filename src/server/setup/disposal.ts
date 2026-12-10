export type Disposal = () => Promise<void> | void;

export function sequenceDisposals(disposals: readonly Disposal[]): Promise<void> {
  return disposals.reduce<Promise<void>>(
    (chain, dispose) => chain.then(() => swallowDisposalFailure(dispose)),
    Promise.resolve(),
  );
}

async function swallowDisposalFailure(dispose: Disposal): Promise<void> {
  try {
    await dispose();
  } catch {
    // Cleanup continues past a failing disposal.
  }
}
