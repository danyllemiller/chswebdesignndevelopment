// Workplace scenarios for The Paycheck (teacher 12/16/2026): "more work place
// readiness scenarios like boss asks them to stay late and they have to
// respond not just pick the right response, or there is a fight at work".
//
// How one plays (server/routes/budgetGame.js, js/student/budget-game.js):
//   * About 1 in 3 times a student opens The Paycheck, a message pops up from
//     their boss, a coworker or a customer. They can close it; it comes back
//     every visit until they answer.
//   * They TYPE what they'd actually say (at least 12 words). That part is not
//     judged: afterwards they see how a professional might say it.
//   * They choose what they DECIDE to do. Decisions are real trade-offs, and
//     each one changes their checking (money, like overtime or a lost shift)
//     and their Boss Trust meter (0-100, everyone starts at 50).
//
// Fields: key (never reuse or rename: answers are stored by key), skill (the
// Workplace Readiness Skill it practices), from, message, ask (the typing
// prompt), decisions [{ key, label, money, trust, outcome }], pro (how a
// professional might say it), tip (one line to remember).
// money: dollars into (+) or out of (-) checking, in play money: the game pays it x 15 since the real
// prices (12/31/2026), unless fixed: true (the story names the amount, like the $10 drawer). trust: Boss Trust points.

const WORK_SCENARIOS = [
  {
    key: 'stay_late', skill: 'Positive Work Ethic', from: 'Your manager, Dana',
    message: "Two people called in sick and we're slammed. Can you stay two extra hours tonight?",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'stay', label: 'Stay the two extra hours', money: 7, trust: 6, outcome: 'You stayed and got paid overtime. Dana noticed. You were tired the next day, though.' },
      { key: 'other_day', label: "Say you can't tonight, but offer an extra shift this weekend", money: 0, trust: 3, outcome: 'Dana took you up on the weekend shift idea. Offering another option kept things positive.' },
      { key: 'no', label: "Say no, you can't stay", money: 0, trust: -2, outcome: 'Dana said okay, but she had to scramble to find someone else.' }
    ],
    pro: '"I can\'t stay tonight because I have a family commitment, but I could pick up a few hours Saturday if that helps."',
    tip: "It's okay to say no. Give a short reason and, if you can, offer another way to help."
  },
  {
    key: 'coworker_fight', skill: 'Conflict Resolution', from: 'In the break room',
    message: 'Two coworkers start shouting at each other over who took the last shift. One shoves the other.',
    ask: 'Later, your manager asks you what happened. What do you tell them?',
    decisions: [
      { key: 'get_manager', label: 'Step back right away and go get a manager', money: 0, trust: 6, outcome: 'The manager got there fast and separated them. Nobody else got hurt.' },
      { key: 'break_up', label: 'Jump in and try to pull them apart yourself', money: -6, trust: -2, outcome: 'You got elbowed and had to leave early, unpaid. Your manager said to get help next time instead.' },
      { key: 'record', label: 'Record it on your phone', money: -5, trust: -8, outcome: 'Posting or filming workplace incidents breaks company policy. You got a written warning and a cut shift.' }
    ],
    pro: '"At about 3:15, Alex and Jordan argued about the schedule, and Jordan pushed Alex. I left and came to get you right away."',
    tip: 'Stay safe, get a manager, and report just the facts: who, what, when.'
  },
  {
    key: 'called_late_bus', skill: 'Effective Communication', from: 'Your phone, 7:40 a.m.',
    message: "Your bus broke down. You're going to be about 30 minutes late to your shift.",
    ask: 'Write the text you send your manager.',
    decisions: [
      { key: 'text_now', label: 'Text your manager right now, before your shift starts', money: -3, trust: 2, outcome: "You lost 30 minutes of pay, but your manager appreciated the heads-up and covered the front." },
      { key: 'just_show', label: 'Just get there as fast as you can and explain when you arrive', money: -3, trust: -4, outcome: 'Your manager didn\'t know where you were and had to cover for you without warning.' }
    ],
    pro: '"Hi Dana, my bus broke down on Carson Street. I\'m on the next one and should be there by 8:30. Sorry for the trouble."',
    tip: 'Tell them before your shift starts, say why, and say when you will be there.'
  },
  {
    key: 'phone_on_shift', skill: 'Professional Conduct with Technology', from: 'Your manager, Dana',
    message: "I noticed you on your phone at the register three times today. What's going on?",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'own_it', label: 'Own it and put your phone in your locker from now on', money: 0, trust: 4, outcome: "Dana said thanks for being straight with her. Problem solved." },
      { key: 'emergency', label: 'Explain you were checking on a family situation, and ask how to handle it next time', money: 0, trust: 2, outcome: 'Dana told you to tell her first next time and step to the back to check your phone.' },
      { key: 'everyone', label: 'Point out that other people are on their phones too', money: 0, trust: -6, outcome: "Dana said she's talking to you about you. The conversation got tense." }
    ],
    pro: '"You\'re right, I was. I\'ll keep my phone in my locker during my shift. If I ever need to check it, I\'ll ask you first."',
    tip: 'When you get feedback, own your part. Blaming others makes it worse.'
  },
  {
    key: 'angry_customer', skill: 'Customer Service', from: 'A customer at your counter',
    message: '"This is the second time you people got my order wrong! I want my money back NOW."',
    ask: 'What do you say to the customer?',
    decisions: [
      { key: 'fix_it', label: 'Apologize, fix the order, and get a manager for the refund', money: 0, trust: 5, outcome: 'The customer calmed down and even said thanks. Your manager liked how you handled it.' },
      { key: 'argue', label: 'Explain it was the kitchen\'s fault, not yours', money: 0, trust: -4, outcome: "The customer got louder. Customers don't care whose fault it was; they want it fixed." },
      { key: 'refund_yourself', label: 'Give the refund yourself from the register', money: -4, trust: -3, outcome: "You aren't allowed to do refunds. The register came up short and it came out of your tips." }
    ],
    pro: '"I\'m really sorry we got it wrong again. Let me fix it right now, and I\'ll get my manager to take care of your refund."',
    tip: 'Stay calm, apologize for the problem, and fix it or get someone who can.'
  },
  {
    key: 'clock_in_friend', skill: 'Integrity', from: 'Your coworker, Marcus',
    message: '"Hey, I\'m running 20 minutes late. Can you clock me in with my number? Nobody will know."',
    ask: 'What do you text Marcus back?',
    decisions: [
      { key: 'no', label: "Say no, and tell him to text the manager", money: 0, trust: 4, outcome: 'Marcus was annoyed for a day. Clocking someone in is time theft, and it gets both people fired.' },
      { key: 'yes', label: 'Clock him in this one time', money: -10, trust: -12, outcome: 'The manager checked the cameras. You both got written up and lost a shift.' }
    ],
    pro: '"Sorry, I can\'t do that. It could get us both fired. Text Dana now so she knows you\'re on your way."',
    tip: "Clocking in for someone else is stealing time. A real friend won't ask you to risk your job."
  },
  {
    key: 'broke_something', skill: 'Integrity', from: 'Stockroom',
    message: 'You knock a box off a shelf and a $40 lamp breaks. Nobody saw it happen.',
    ask: 'What do you tell your manager?',
    decisions: [
      { key: 'tell', label: 'Tell your manager right away', money: 0, trust: 6, outcome: "Accidents happen. Your manager said thanks for telling her and showed you a safer way to stack boxes." },
      { key: 'hide', label: 'Put the pieces in the trash and say nothing', money: -8, trust: -10, outcome: 'Inventory came up short and the camera showed what happened. Hiding it was a much bigger problem than the lamp.' }
    ],
    pro: '"I knocked a box off the top shelf and one of the lamps broke. I\'m sorry. I can show you where it happened."',
    tip: 'Report mistakes fast. Covering one up turns an accident into a trust problem.'
  },
  {
    key: 'school_event', skill: 'Time and Resource Management', from: 'This week\'s schedule',
    message: "You're scheduled Friday night, but that's your sister's graduation. The schedule came out today.",
    ask: 'Write what you say to your manager.',
    decisions: [
      { key: 'ask_now', label: 'Ask today and offer to find someone to swap with', money: 0, trust: 4, outcome: 'Your coworker took Friday and you took her Sunday. Your manager approved it.' },
      { key: 'day_of', label: 'Wait and call in sick Friday', money: -6, trust: -8, outcome: 'A coworker saw your graduation photos online. Calling in sick when you aren\'t is dishonest.' },
      { key: 'work_it', label: 'Just work it and miss the graduation', money: 6, trust: 1, outcome: 'You got paid, but you missed something that matters to your family. Asking early usually works.' }
    ],
    pro: '"I just saw I\'m on Friday night, and that\'s my sister\'s graduation. Could I swap with someone? I already asked Priya and she can cover."',
    tip: 'Ask for time off as early as you can, and come with a solution.'
  },
  {
    key: 'rude_joke', skill: 'Diversity Awareness', from: 'Lunch break',
    message: 'A coworker makes a joke about another coworker\'s accent. A few people laugh.',
    ask: 'What do you say in the moment, or to your manager after?',
    decisions: [
      { key: 'speak_up', label: 'Say calmly that it isn\'t funny, then change the subject', money: 0, trust: 3, outcome: 'It got quiet for a second. Later, the coworker with the accent thanked you.' },
      { key: 'report', label: 'Tell your manager privately after break', money: 0, trust: 4, outcome: 'Your manager talked to the coworker and reminded the team about respect at work.' },
      { key: 'laugh', label: 'Laugh along so it isn\'t awkward', money: 0, trust: -6, outcome: 'Laughing along makes it seem okay. Your manager heard about it from someone else.' }
    ],
    pro: '"Hey, that\'s not cool. Anyway, did anyone see the new schedule?"',
    tip: 'Respect everyone. A short, calm "not cool" is enough; you can also tell a manager.'
  },
  {
    key: 'train_new_hire', skill: 'Teamwork', from: 'Your manager, Dana',
    message: "You're doing great. Would you train our new hire, Sam, on the register this week?",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'yes', label: 'Say yes and ask what she wants Sam to learn first', money: 3, trust: 6, outcome: 'Sam learned fast. Dana gave you a small bonus for training.' },
      { key: 'busy', label: "Say you're too busy with your own work", money: 0, trust: -3, outcome: 'Dana asked someone else. Training others is how people get noticed for raises.' }
    ],
    pro: '"Thanks, I\'d be glad to. Is there anything you want me to focus on first, like returns or closing out the drawer?"',
    tip: 'Being asked to train someone is a compliment. Say yes when you can.'
  },
  {
    key: 'criticism', skill: 'Self-Representation', from: 'Your manager, Dana',
    message: "Your work is good, but you've been leaving your station messy at closing. Other people have to clean it.",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'accept', label: 'Thank her and ask what "clean" should look like', money: 0, trust: 5, outcome: 'Dana showed you the closing checklist. Easy fix.' },
      { key: 'excuse', label: 'Explain that you always run out of time', money: 0, trust: -2, outcome: 'Dana said to start cleaning 15 minutes earlier. You still need to fix it.' },
      { key: 'quiet', label: 'Say "okay" and walk away', money: 0, trust: -1, outcome: "Dana wasn't sure you understood. A real answer shows you're listening." }
    ],
    pro: '"Thanks for telling me. I didn\'t realize. Is there a checklist I can follow so I don\'t miss anything?"',
    tip: 'Take feedback without getting defensive. Thank them and ask how to do it right.'
  },
  {
    key: 'wet_floor', skill: 'Workplace Safety', from: 'Aisle 4',
    message: 'You see a spilled drink across the floor. Customers are walking around it.',
    ask: 'What do you say or do? Type what you would tell your coworkers or manager.',
    decisions: [
      { key: 'cone_clean', label: 'Put out a wet-floor sign and clean it up right away', money: 0, trust: 4, outcome: 'Nobody slipped. Your manager saw you handle it without being asked.' },
      { key: 'later', label: "Finish what you're doing first; someone else will get it", money: -5, trust: -6, outcome: 'A customer slipped. The store had an injury report to file, and you lost a shift for not reporting it.' }
    ],
    pro: '"There\'s a spill in aisle 4. I put a sign out and I\'m grabbing the mop now."',
    tip: 'A hazard is everyone\'s job. Block it off, clean it, or tell someone right away.'
  },
  {
    key: 'social_media', skill: 'Professional Conduct with Technology', from: 'After a bad shift',
    message: 'Your shift was awful. You want to post about your manager and a rude customer.',
    ask: 'Write what you would actually post, or what you would do instead.',
    decisions: [
      { key: 'vent_offline', label: 'Vent to a friend in person instead of posting', money: 0, trust: 1, outcome: 'You felt better and nothing ended up online with your name on it.' },
      { key: 'post', label: 'Post it, but leave out the store name', money: -10, trust: -10, outcome: 'A coworker recognized the story and showed the manager. Posting about work can get you fired.' }
    ],
    pro: 'Instead of posting: "Rough day. Going to get some rest." (Nothing about work, coworkers or customers.)',
    tip: 'Anything you post can reach your boss. Keep work complaints offline.'
  },
  {
    key: 'raise', skill: 'Job Acquisition and Advancement', from: 'Your six-month mark',
    message: "You've worked here six months, always on time, and you train new people. You want to ask for a raise.",
    ask: 'Write what you say to your manager.',
    decisions: [
      { key: 'ask_meeting', label: 'Ask for a short meeting and bring examples of your work', money: 6, trust: 4, outcome: "Your manager gave you a small raise and said she'd revisit it in three months." },
      { key: 'ask_busy', label: 'Ask in the middle of a busy rush', money: 0, trust: -2, outcome: 'Your manager said "not now." Timing matters.' },
      { key: 'dont_ask', label: "Don't ask; wait for them to offer", money: 0, trust: 0, outcome: 'Nothing changed. Most raises happen because someone asks.' }
    ],
    pro: '"Could we meet for ten minutes this week? I\'d like to talk about my pay. I\'ve been on time every shift and I\'ve trained three new people."',
    tip: 'Ask at a calm time, and bring facts about what you have done.'
  },
  {
    key: 'sick_day', skill: 'Health and Wellness', from: 'Your alarm, 6:30 a.m.',
    message: 'You wake up with a fever and a bad cough. Your shift starts at 9.',
    ask: 'Write the message you send your manager.',
    decisions: [
      { key: 'call_early', label: 'Call or text your manager now and stay home', money: -6, trust: 2, outcome: "You lost a day of pay, but you didn't get your coworkers sick. Your manager appreciated the early notice." },
      { key: 'go_anyway', label: 'Go in anyway so you get paid', money: 3, trust: -4, outcome: 'Two coworkers got sick the next week. Your manager sent you home halfway through the shift.' }
    ],
    pro: '"Hi Dana, I woke up with a fever and a bad cough, so I can\'t come in today. I wanted to let you know early so you can find coverage."',
    tip: 'When you\'re sick, tell your manager as early as possible and stay home.'
  },
  {
    key: 'credit_stolen', skill: 'Conflict Resolution', from: 'Team meeting',
    message: 'Your coworker presents your idea for the new display as their own. The manager loves it.',
    ask: 'What do you say to your coworker after the meeting?',
    decisions: [
      { key: 'talk_privately', label: 'Talk to your coworker privately and calmly', money: 0, trust: 2, outcome: 'Your coworker apologized and told the manager it was a team idea.' },
      { key: 'call_out', label: 'Call them out in front of the whole team', money: 0, trust: -5, outcome: 'It turned into an argument in front of everyone. Your manager pulled you both aside.' },
      { key: 'say_nothing', label: 'Say nothing', money: 0, trust: 0, outcome: 'Nothing changed. Next time, share ideas in writing or say them in the meeting yourself.' }
    ],
    pro: '"Hey, the display idea in the meeting was the one I showed you Tuesday. I\'d like credit for it too. Can we tell Dana it was ours?"',
    tip: 'Handle conflict privately and calmly first. Stick to the facts.'
  },
  {
    key: 'found_cash', skill: 'Integrity', from: 'Closing shift',
    message: 'While closing, you find $20 on the floor near the register.',
    ask: 'What do you tell your manager?',
    decisions: [
      { key: 'turn_in', label: 'Turn it in to your manager', money: 0, trust: 6, outcome: 'A customer called looking for it the next day. Your manager told the whole team you were honest.' },
      { key: 'keep', label: 'Keep it. Finders keepers.', money: 20, fixed: true, trust: -12, outcome: 'The register camera saw you pick it up. You had to pay it back and got a written warning.' }
    ],
    pro: '"I found a $20 bill on the floor by register 2 while I was closing. Here it is, in case someone calls about it."',
    tip: 'Anything you find at work belongs to the business or a customer. Turn it in.'
  },
  {
    key: 'friend_discount', skill: 'Integrity', from: 'Your friend, at your register',
    message: '"Come on, just ring it up with your employee discount. Nobody checks."',
    ask: 'What do you say to your friend?',
    decisions: [
      { key: 'no', label: 'Say no; the discount is only for you', money: 0, trust: 3, outcome: 'Your friend paid full price and got over it.' },
      { key: 'yes', label: 'Give them the discount', money: -8, trust: -10, outcome: 'Discount use gets checked. You lost your employee discount and a shift.' }
    ],
    pro: '"I can\'t, it\'s only for employees, and they check. I don\'t want to lose my job over it."',
    tip: 'Rules about discounts and money are checked. Breaking them costs more than you save.'
  },
  {
    key: 'too_many_hours', skill: 'Health and Wellness', from: 'Your manager, Dana',
    message: 'Can you work every day this week, including two closing shifts on school nights?',
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'some', label: 'Agree to some shifts and explain your school-night limit', money: 4, trust: 3, outcome: 'Dana gave you the weekend and one weeknight. Knowing your limits is professional.' },
      { key: 'all', label: 'Say yes to everything', money: 10, trust: 2, outcome: 'You made extra money, but you were exhausted and your grades slipped.' },
      { key: 'none', label: 'Say no to all of them', money: 0, trust: -2, outcome: 'Dana had to find someone else for every shift.' }
    ],
    pro: '"I can do Saturday and Sunday, and one weeknight if I\'m out by 9. I need the other nights for school."',
    tip: 'Know your limits and say them clearly. A partial yes often works best.'
  },
  {
    key: 'customer_disability', skill: 'Customer Service', from: 'At the front door',
    message: 'A customer using a wheelchair can\'t reach the top shelf and looks frustrated.',
    ask: 'What do you say to the customer?',
    decisions: [
      { key: 'offer', label: 'Ask if they would like help reaching anything', money: 0, trust: 4, outcome: 'They said yes, found what they needed, and thanked you by name to your manager.' },
      { key: 'wait', label: 'Wait for them to ask', money: 0, trust: -1, outcome: 'They left without buying anything. Offering help politely is good service.' }
    ],
    pro: '"Hi! Would you like me to grab anything from the top shelf for you?"',
    tip: 'Offer help respectfully, then let the person decide.'
  },
  {
    key: 'two_weeks', skill: 'Job Acquisition and Advancement', from: 'A new job offer',
    message: 'You got a better job offer. It starts in three weeks.',
    ask: 'Write what you say to your current manager.',
    decisions: [
      { key: 'two_weeks', label: 'Give two weeks\' notice in person', money: 0, trust: 6, outcome: 'Your manager said she\'d be happy to be a reference anytime.' },
      { key: 'just_quit', label: 'Stop showing up when the new job starts', money: -8, trust: -15, outcome: 'Your last paycheck was held up, and this job will never be a good reference.' }
    ],
    pro: '"I\'ve accepted another position, and my last day will be the 20th. Thank you for everything you\'ve taught me. I\'ll help train my replacement."',
    tip: 'Leave on good terms: two weeks\' notice, in person, and say thank you.'
  },
  {
    key: 'dress_code', skill: 'Self-Representation', from: 'Your manager, Dana',
    message: 'You show up in ripped jeans. The dress code says black pants, no rips.',
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'fix', label: 'Apologize and ask if you can change on your break', money: -2, trust: 1, outcome: 'Dana let you run home on your break. You lost a little time, but fixed it.' },
      { key: 'argue', label: 'Say the rule is dumb', money: -5, trust: -6, outcome: 'Dana sent you home for the day, unpaid.' }
    ],
    pro: '"I\'m sorry, I grabbed the wrong pants this morning. Could I go change on my break?"',
    tip: 'Follow the dress code, and fix it fast when you miss.'
  },
  {
    key: 'wrong_change', skill: 'Problem Solving', from: 'Register count',
    message: 'Your drawer is $10 short at the end of the night. You think you gave someone the wrong change.',
    ask: 'What do you tell your manager?',
    decisions: [
      { key: 'report', label: 'Tell your manager what you think happened', money: 0, trust: 3, outcome: 'Your manager checked the receipts, found the mistake, and showed you how to count change back.' },
      { key: 'cover', label: 'Put $10 of your own money in the drawer', money: -10, fixed: true, trust: -2, outcome: 'It hid the mistake, so you never learned what went wrong, and you lost $10.' }
    ],
    pro: '"My drawer is $10 short. I think I gave a customer too much change around 6. Can you help me check the receipts?"',
    tip: 'Report money problems honestly so they can be fixed.'
  },
  {
    key: 'teammate_slacking', skill: 'Teamwork', from: 'Group closing shift',
    message: 'Your closing partner has been on their phone for an hour while you do all the cleaning.',
    ask: 'What do you say to your partner?',
    decisions: [
      { key: 'ask_split', label: 'Ask them to split the remaining jobs', money: 0, trust: 2, outcome: 'They said sorry and took the bathrooms. You both left on time.' },
      { key: 'do_all', label: 'Do it all yourself and stay quiet', money: 2, trust: 1, outcome: 'You got a little overtime, but you were frustrated and it will happen again.' },
      { key: 'blow_up', label: 'Yell at them', money: 0, trust: -5, outcome: 'Now you are both upset, and the manager heard about the yelling, not the phone.' }
    ],
    pro: '"Hey, we still have the bathrooms and the floors left. Can you take the bathrooms so we can both get out on time?"',
    tip: 'Ask directly and kindly for a fair split before you go to a manager.'
  },
  {
    key: 'new_idea', skill: 'Creativity and Innovation', from: 'Slow afternoon',
    message: 'You notice customers always wait in a long line at one register. You have an idea to fix it.',
    ask: 'Write how you would share your idea with your manager.',
    decisions: [
      { key: 'share', label: 'Share the idea with your manager', money: 3, trust: 5, outcome: 'Your manager tried it, lines got shorter, and you got a small bonus.' },
      { key: 'keep', label: "Keep it to yourself; it's not your job", money: 0, trust: 0, outcome: 'Nothing changed. Good ideas help you stand out.' }
    ],
    pro: '"I\'ve noticed everyone lines up at register 1 because it\'s by the door. What if we put a sign by register 3? I could make one."',
    tip: 'Share ideas with a problem, a fix, and an offer to help.'
  },
  {
    key: 'harassment', skill: 'Workplace Safety', from: 'A coworker',
    message: 'A coworker keeps making comments about how you look, even after you told them to stop.',
    ask: 'Write what you say to your manager (or the person above your manager).',
    decisions: [
      { key: 'report', label: 'Report it to your manager or HR', money: 0, trust: 4, outcome: 'Your manager took it seriously, wrote it down, and talked to the coworker. It stopped.' },
      { key: 'ignore', label: 'Ignore it and hope it stops', money: 0, trust: 0, outcome: 'It didn\'t stop. You have a right to work without harassment; reporting it is the next step.' }
    ],
    pro: '"I need to report something. Jordan keeps commenting on my body. I told him to stop last week and he hasn\'t. It makes me uncomfortable at work."',
    tip: 'You never have to put up with harassment. Report it, and write down dates and what was said.'
  },
  {
    key: 'language_coworker', skill: 'Diversity Awareness', from: 'Your new coworker, Lin',
    message: "Lin is still learning English and doesn't understand the closing steps. Others are getting impatient.",
    ask: 'What do you say to Lin?',
    decisions: [
      { key: 'show', label: 'Show Lin each step and point to the checklist', money: 0, trust: 4, outcome: 'Lin caught on fast and now helps you with stocking.' },
      { key: 'do_it', label: 'Just do Lin\'s part so it gets done', money: 1, trust: 0, outcome: 'It got done, but Lin still doesn\'t know how, so it happens again tomorrow.' }
    ],
    pro: '"Let me show you. First the lights, then count the drawer, then lock the back door. This list has all the steps."',
    tip: 'Be patient and show, not just tell. Everyone was new once.'
  },
  {
    key: 'mistake_boss_blames', skill: 'Effective Communication', from: 'Your manager, Dana',
    message: "Dana thinks you forgot to restock the cooler, but it was the morning shift's job.",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'calm_facts', label: 'Calmly explain, and offer to restock it now', money: 0, trust: 4, outcome: 'Dana checked the schedule, apologized, and thanked you for jumping in.' },
      { key: 'defensive', label: 'Tell her it\'s not your fault and walk away', money: 0, trust: -4, outcome: "You were right, but walking away made it look like you didn't care." }
    ],
    pro: '"I think that was on the morning schedule, but no problem. I can restock it now so it\'s ready."',
    tip: 'Correct mistakes calmly with facts, and focus on fixing the problem.'
  },
  {
    key: 'late_again', skill: 'Positive Work Ethic', from: 'Your manager, Dana',
    message: "This is the third time you've been late this month. What's going on?",
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'plan', label: 'Own it and explain your plan to be on time', money: 0, trust: 3, outcome: 'Dana said she\'d hold you to it. You started taking the earlier bus.' },
      { key: 'excuses', label: 'List all the reasons it wasn\'t your fault', money: -4, trust: -5, outcome: 'Dana cut one of your shifts next week.' }
    ],
    pro: '"You\'re right, and I\'m sorry. I\'m going to take the 7:10 bus instead of the 7:40 so I\'m here early."',
    tip: 'When there is a pattern, own it and say exactly what you\'ll change.'
  },
  {
    key: 'shift_swap_ask', skill: 'Teamwork', from: 'Your coworker, Priya',
    message: '"Can you take my Saturday shift? My grandma is visiting from out of town."',
    ask: 'What do you text Priya?',
    decisions: [
      { key: 'yes', label: 'Say yes if your manager approves', money: 5, trust: 3, outcome: 'You got the extra hours, and Priya owes you one.' },
      { key: 'no_kind', label: "Say no kindly; you have plans", money: 0, trust: 0, outcome: 'Priya found someone else. Saying no kindly is fine.' }
    ],
    pro: '"I can do it if Dana says it\'s okay! Want to text her and copy me?"',
    tip: 'Shift swaps go through the manager, every time.'
  },
  {
    key: 'safety_ladder', skill: 'Workplace Safety', from: 'Stockroom',
    message: 'The ladder you need has a cracked step. Your manager wants the top shelf stocked now.',
    ask: 'What do you tell your manager?',
    decisions: [
      { key: 'report', label: 'Tell your manager the ladder is broken before using it', money: 0, trust: 4, outcome: 'Your manager tagged the ladder and found a safe one. Stocking took 10 minutes longer.' },
      { key: 'use_it', label: 'Use it carefully; it\'s only one step', money: -8, trust: -3, outcome: 'The step gave out and you twisted your ankle. Two days of missed shifts.' }
    ],
    pro: '"The ladder in back has a cracked step. I don\'t think it\'s safe. Is there another one I can use?"',
    tip: 'Never use broken equipment. Report it, even if it slows things down.'
  },
  {
    key: 'praise', skill: 'Self-Representation', from: 'Your manager, Dana',
    message: 'A customer called to say you were the most helpful person they have ever met at a store!',
    ask: 'What do you say to Dana?',
    decisions: [
      { key: 'thanks_team', label: 'Thank her and mention your team helped too', money: 2, trust: 4, outcome: 'Dana shared it at the team meeting, and everyone got a shout-out.' },
      { key: 'brag', label: 'Say you are clearly the best one here', money: 0, trust: -1, outcome: 'Dana laughed, but your coworkers did not.' }
    ],
    pro: '"Thank you! That means a lot. Marcus helped me find what she needed, too."',
    tip: 'Accept praise with a thank-you, and share credit when others helped.'
  },
  {
    key: 'confidential', skill: 'Integrity', from: 'Your friend',
    message: '"You work there, right? How much does your manager make? And who got fired last week?"',
    ask: 'What do you say to your friend?',
    decisions: [
      { key: 'private', label: "Say that's private work stuff", money: 0, trust: 3, outcome: 'Your friend dropped it. Keeping work information private builds trust.' },
      { key: 'tell', label: 'Tell them what you heard', money: 0, trust: -8, outcome: 'It got back to your manager. Sharing private work information is a firing offense at many jobs.' }
    ],
    pro: '"I can\'t really talk about that, it\'s private. But I like working there!"',
    tip: 'Pay, firings and customer information are confidential.'
  }
];

const WORK_SKILLS = [...new Set(WORK_SCENARIOS.map(s => s.skill))];

module.exports = { WORK_SCENARIOS, WORK_SKILLS };
