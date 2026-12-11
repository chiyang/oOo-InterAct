declare module 'plotly.js-basic-dist-min' {
  const plotly: {
    react(element: HTMLDivElement, data: Array<Record<string, unknown>>, layout: Record<string, unknown>, config: Record<string, unknown>): Promise<unknown>;
    purge(element: HTMLDivElement): void;
  };
  export default plotly;
}
