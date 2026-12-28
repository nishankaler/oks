const greetings = {
  morning: [
    'What should we build today?',
    'Morning! Where do we start?',
    'Got an idea brewing?',
    'What’s first on the list?',
  ],
  afternoon: [
    'What’s the plan this afternoon?',
    'Ready to pick up where we left off?',
    'What could use a little polish?',
    'Want to try something new?',
  ],
  evening: [
    'What are we making this evening?',
    'Time for a side project?',
    'What’s on your mind tonight?',
    'Anything we can wrap up today?',
  ],
  night: [
    'What do we build tonight?',
    'Got a late-night idea?',
    'What should we experiment with?',
    'One last fix before bed?',
  ],
}

export function timeOfDay(hour) {
  if (hour < 5 || hour >= 22) return 'night'
  if (hour < 12) return 'morning'
  if (hour < 17) return 'afternoon'
  return 'evening'
}

export function nextGreeting(period, previous) {
  const lines = greetings[period]
  return lines[(lines.indexOf(previous) + 1) % lines.length]
}
