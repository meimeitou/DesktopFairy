// The receiving composer may still be loading after a tab or split is opened.
export function createDraftChannel<T extends { topicId: string }>(check: (input: T) => void) {
  type Receive = (input: T) => Promise<void>;
  const destinations = new Map<string, Receive>();
  return {
    listen(topicId: string, receive: Receive) {
      destinations.set(topicId, receive);
      return () => {
        if (destinations.get(topicId) === receive) destinations.delete(topicId);
      };
    },
    async stage(input: T) {
      for (let i = 0; i < 80; i++) {
        check(input);
        const receive = destinations.get(input.topicId);
        if (receive) return receive(input);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("目标对话尚未就绪，请重试");
    },
  };
}
