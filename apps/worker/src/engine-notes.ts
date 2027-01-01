/**
 * What the gateway's beats have for the engine to read, each once however
 * often it came: they wait here for the next tool result.
 */
export class EngineNotes {
  private readonly heard = new Set<string>();
  private waiting: string[] = [];

  hear(notes: readonly string[]): void {
    for (const note of notes) {
      if (this.heard.has(note)) continue;
      this.heard.add(note);
      this.waiting.push(note);
    }
  }

  /** What is so again is told again, unlike what a beat repeats. */
  tell(note: string): void {
    this.waiting.push(note);
  }

  take(): string[] {
    const taken = this.waiting;
    this.waiting = [];
    return taken;
  }
}
