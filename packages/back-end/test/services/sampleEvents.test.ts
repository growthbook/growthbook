import { cardEventNames, previewEventNames } from "shared/events";
import { eventRegistry } from "shared/validators";
import { notificationCardEventNames } from "back-end/src/services/notificationCards/renderNotificationCard";
import {
  getSampleEventPayload,
  sampleEventNames,
} from "back-end/src/services/notifications/sampleEvents";

const eventSchemas = Object.entries(eventRegistry).flatMap(
  ([resource, events]) =>
    Object.entries(events).map(([event, definition]) => ({
      name: `${resource}.${event}`,
      schema: definition.schema,
    })),
);

const context = {
  userId: "user_test",
  email: "test@example.com",
  userName: "Test User",
};

test.each(previewEventNames)(
  "%s sample satisfies its canonical payload schema",
  (eventName) => {
    const schema = eventSchemas.find(({ name }) => name === eventName)?.schema;
    expect(schema).toBeDefined();
    const event = getSampleEventPayload({ context, eventName });
    expect(schema?.safeParse(event.data.object)).toEqual(
      expect.objectContaining({ success: true }),
    );
    expect(event.event).toBe(eventName);
    expect(event.object).toBe(eventName.split(".")[0]);
    expect(event.user).toEqual({
      type: "dashboard",
      id: context.userId,
      email: context.email,
      name: context.userName,
    });
  },
);

test("shared preview metadata exactly matches server sample factories", () => {
  expect([...sampleEventNames].sort()).toEqual([...previewEventNames].sort());
});

test("shared card metadata exactly matches server producers", () => {
  expect([...notificationCardEventNames].sort()).toEqual(
    [...cardEventNames].sort(),
  );
});
