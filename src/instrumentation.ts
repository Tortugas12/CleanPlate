export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const [{ kickJobRunner }, { warmDiscoverRecommendations }] =
      await Promise.all([
        import('@/server/extract/jobRunner'),
        import('@/server/discover/themealdb'),
      ]);

    void kickJobRunner().catch((err) => {
      console.warn(
        '[instrumentation] Failed to kick job runner on boot:',
        err instanceof Error ? err.message : String(err),
      );
    });
    void warmDiscoverRecommendations().catch(() => undefined);
  }
}
