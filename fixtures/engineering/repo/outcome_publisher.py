# Synthetic read-only snapshot of the Relaydesk producer at commit demo-a17.
def on_ticket_closed(event, outbox):
    # v1.8 uses closure as the trigger. There is no final-actor eligibility check here.
    outbox.append(new_id=True, ticket_id=event.ticket_id, source=event.activity_id,
                  meter_name="ticket_outcome", units=1)

def replay_closure(stored_event, outbox):
    # A redelivery gets a new transport ID for the same business outcome.
    on_ticket_closed(stored_event, outbox)
