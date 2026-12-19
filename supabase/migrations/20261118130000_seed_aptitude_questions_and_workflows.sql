-- Seeds an original, curated offline question bank and adds secure exam RPCs.
-- The API returns question text/options only until a response is checked or submitted.
begin;

insert into public.aptitude_questions
  (category_id, topic_id, difficulty, question_text, options, correct_option, explanation, hint)
select s.category_id, s.topic_id, s.difficulty, s.question_text, s.options, s.correct_option, s.explanation, s.hint
from jsonb_to_recordset($seed$
[
 {"category_id":"quantitative","topic_id":"percentages","difficulty":"easy","question_text":"What is 25% of 240?","options":["60","50","80","40"],"correct_option":0,"explanation":"25% is one quarter. 240 ÷ 4 = 60.","hint":"Convert 25% to one quarter."},
 {"category_id":"quantitative","topic_id":"hcf-lcm","difficulty":"easy","question_text":"What is the HCF of 18 and 24?","options":["3","6","9","12"],"correct_option":1,"explanation":"The common factors are 1, 2, 3 and 6. The greatest is 6.","hint":"List the prime factors of both numbers."},
 {"category_id":"quantitative","topic_id":"average","difficulty":"easy","question_text":"What is the average of 6, 8 and 10?","options":["7","8","9","24"],"correct_option":1,"explanation":"Their sum is 24 and there are 3 numbers, so the mean is 24 ÷ 3 = 8.","hint":"Add the values, then divide by three."},
 {"category_id":"quantitative","topic_id":"simple-interest","difficulty":"easy","question_text":"Find the simple interest on ₹1,000 at 5% per year for 2 years.","options":["₹50","₹100","₹105","₹1,100"],"correct_option":1,"explanation":"SI = PRT/100 = 1000 × 5 × 2 / 100 = ₹100.","hint":"Use principal × rate × years ÷ 100."},
 {"category_id":"quantitative","topic_id":"ratio-proportion","difficulty":"easy","question_text":"A sum of ₹50 is divided in the ratio 2:3. What is the smaller share?","options":["₹10","₹20","₹25","₹30"],"correct_option":1,"explanation":"There are 5 equal parts, each worth ₹10. The smaller share is 2 × ₹10 = ₹20.","hint":"Find the value of one ratio part."},
 {"category_id":"quantitative","topic_id":"profit-loss","difficulty":"medium","question_text":"An item marked at ₹800 is sold at a 20% discount. What is its selling price?","options":["₹600","₹620","₹640","₹680"],"correct_option":2,"explanation":"A 20% discount leaves 80% of ₹800: 0.8 × 800 = ₹640.","hint":"Find 80% of the marked price."},
 {"category_id":"quantitative","topic_id":"time-work","difficulty":"medium","question_text":"A can complete a job in 12 days and B in 18 days. How long do they take working together at constant rates?","options":["6 days","7.2 days","9 days","15 days"],"correct_option":1,"explanation":"Combined rate = 1/12 + 1/18 = 5/36 job per day. Time = 36/5 = 7.2 days.","hint":"Add work rates, not completion times."},
 {"category_id":"quantitative","topic_id":"speed-distance","difficulty":"medium","question_text":"A car travels 150 km in 3 hours. What is its average speed?","options":["45 km/h","50 km/h","55 km/h","60 km/h"],"correct_option":1,"explanation":"Speed = distance ÷ time = 150 ÷ 3 = 50 km/h.","hint":"Divide total distance by total time."},
 {"category_id":"quantitative","topic_id":"compound-interest","difficulty":"medium","question_text":"What compound interest is earned on ₹1,000 at 10% annually for 2 years?","options":["₹200","₹210","₹220","₹121"],"correct_option":1,"explanation":"The amount is 1000 × 1.1² = ₹1,210, so interest is ₹210.","hint":"Apply the growth factor for each year, then subtract principal."},
 {"category_id":"quantitative","topic_id":"trains","difficulty":"medium","question_text":"A 120 m train moves at 54 km/h. How many seconds does it take to pass a pole?","options":["6","8","10","12"],"correct_option":1,"explanation":"54 km/h = 15 m/s. Time = 120 ÷ 15 = 8 seconds.","hint":"Convert km/h to m/s by multiplying by 5/18."},
 {"category_id":"quantitative","topic_id":"number-system","difficulty":"hard","question_text":"What is the remainder when 7⁴ is divided by 5?","options":["0","1","2","4"],"correct_option":1,"explanation":"7 leaves remainder 2. Then 2⁴ = 16, which leaves remainder 1 when divided by 5.","hint":"Reduce the base modulo 5 first."},
 {"category_id":"quantitative","topic_id":"partnership","difficulty":"hard","question_text":"A invests ₹6,000 for 12 months and B invests ₹8,000 for 9 months. How should their ₹7,000 profit be shared?","options":["₹3,000 and ₹4,000","₹3,500 each","₹2,800 and ₹4,200","₹4,000 and ₹3,000"],"correct_option":1,"explanation":"Capital-time products are 6000×12 and 8000×9, both 72,000, so the profit is shared equally.","hint":"Compare each capital multiplied by its investment duration."},
 {"category_id":"quantitative","topic_id":"probability","difficulty":"hard","question_text":"Two fair coins are tossed. What is the probability of getting exactly one head?","options":["1/4","1/3","1/2","3/4"],"correct_option":2,"explanation":"The equally likely outcomes are HH, HT, TH and TT. HT and TH give exactly one head, so the probability is 2/4 = 1/2.","hint":"Write all four equally likely outcomes."},
 {"category_id":"quantitative","topic_id":"mixtures-alligation","difficulty":"hard","question_text":"A 20 L solution is 30% acid. How much pure acid must be added to make it 40% acid?","options":["2 L","3⅓ L","4 L","5 L"],"correct_option":1,"explanation":"There are 6 L of acid. If x L is added, (6+x)/(20+x)=0.4, so 0.6x=2 and x=3⅓ L.","hint":"The original acid amount stays 6 L; include added acid in the new total."},
 {"category_id":"quantitative","topic_id":"progressions","difficulty":"hard","question_text":"What is the 10th term of the arithmetic progression 3, 7, 11, …?","options":["35","39","40","43"],"correct_option":1,"explanation":"The first term is 3 and common difference is 4. The 10th term is 3 + 9×4 = 39.","hint":"Use aₙ = a + (n−1)d."},

 {"category_id":"reasoning","topic_id":"number-series","difficulty":"easy","question_text":"What number comes next: 2, 4, 6, 8, …?","options":["9","10","11","12"],"correct_option":1,"explanation":"Each term increases by 2, so the next term is 10.","hint":"Compare consecutive differences."},
 {"category_id":"reasoning","topic_id":"alphabet-series","difficulty":"easy","question_text":"Which letter comes next: B, D, F, …?","options":["G","H","I","J"],"correct_option":1,"explanation":"The sequence advances two alphabet positions each time: B, D, F, H.","hint":"Count the position change between letters."},
 {"category_id":"reasoning","topic_id":"analogy","difficulty":"easy","question_text":"Bird is to nest as bee is to …?","options":["Web","Hive","Burrow","Stable"],"correct_option":1,"explanation":"A nest is a bird’s home; a hive is a bee’s home.","hint":"Identify the home associated with each animal."},
 {"category_id":"reasoning","topic_id":"ranking-ordering","difficulty":"easy","question_text":"Mira is 7th from the left and 9th from the right in a row. How many people are in the row?","options":["14","15","16","17"],"correct_option":1,"explanation":"Total = left rank + right rank − 1 = 7 + 9 − 1 = 15.","hint":"The ranked person is counted from both ends."},
 {"category_id":"reasoning","topic_id":"classification","difficulty":"easy","question_text":"Which number is the odd one out: 4, 9, 16, 20?","options":["4","9","16","20"],"correct_option":3,"explanation":"4, 9 and 16 are perfect squares; 20 is not.","hint":"Check whether each number is a perfect square."},
 {"category_id":"reasoning","topic_id":"syllogisms","difficulty":"medium","question_text":"All poets are readers. Some readers are runners. Does it follow that some poets are runners?","options":["Yes, always","No, not necessarily","All runners are poets","No poets are readers"],"correct_option":1,"explanation":"The readers who run could be different from the poets. The premises do not guarantee an overlap.","hint":"Place the “some readers” group outside the poets if possible."},
 {"category_id":"reasoning","topic_id":"direction-sense","difficulty":"medium","question_text":"Ravi walks 4 km east, then 3 km north. What is his shortest distance and direction from the start?","options":["5 km northeast","7 km northeast","5 km southeast","1 km north"],"correct_option":0,"explanation":"The legs form a 3-4-5 right triangle. He is 5 km away to the northeast.","hint":"Use the perpendicular legs as a right triangle."},
 {"category_id":"reasoning","topic_id":"clock","difficulty":"medium","question_text":"What is the smaller angle between clock hands at 3:00?","options":["60°","90°","120°","180°"],"correct_option":1,"explanation":"At 3:00 the minute hand is at 12 and the hour hand at 3, a quarter-turn or 90° apart.","hint":"Each hour mark is 30° apart."},
 {"category_id":"reasoning","topic_id":"coding-decoding","difficulty":"medium","question_text":"If each letter is replaced by the next letter in the alphabet, how is CAT coded?","options":["DBU","DBT","CBU","EBV"],"correct_option":0,"explanation":"C→D, A→B and T→U, giving DBU.","hint":"Shift each letter forward by one place."},
 {"category_id":"reasoning","topic_id":"calendar","difficulty":"medium","question_text":"If January 1 is Monday in a non-leap year, what day is January 1 the following year?","options":["Monday","Tuesday","Wednesday","Thursday"],"correct_option":1,"explanation":"A non-leap year has 365 days, which shifts the weekday by one day.","hint":"Find 365 modulo 7."},
 {"category_id":"reasoning","topic_id":"seating-arrangements","difficulty":"hard","question_text":"Four people A, B, C and D sit in a row. A is at the left end, B is immediately right of A, and D is at the right end. Who sits third?","options":["A","B","C","D"],"correct_option":2,"explanation":"The order is A, B, C, D, so C occupies the third seat.","hint":"Fill the fixed end seats and the position beside A first."},
 {"category_id":"reasoning","topic_id":"blood-relations","difficulty":"hard","question_text":"Nina is the sister of Omar. Omar is the father of Pia. How is Nina related to Pia?","options":["Mother","Aunt","Sister","Grandmother"],"correct_option":1,"explanation":"Nina is the sister of Pia’s father, so Nina is Pia’s aunt.","hint":"Draw the parent link from Omar to Pia."},
 {"category_id":"reasoning","topic_id":"data-sufficiency","difficulty":"hard","question_text":"Is integer n even? (1) n is divisible by 4. (2) n is divisible by 3.","options":["Statement 1 alone is sufficient","Statement 2 alone is sufficient","Both are required","Neither is sufficient"],"correct_option":0,"explanation":"Any integer divisible by 4 is even. Divisibility by 3 alone allows both odd and even numbers.","hint":"Test each statement separately."},
 {"category_id":"reasoning","topic_id":"statement-conclusions","difficulty":"hard","question_text":"Statement: Two of the city’s eight bus routes received extra buses. Conclusion: Every route now has more frequent service. Does the conclusion follow?","options":["Yes, directly","No, the evidence covers only two routes","Yes, because buses were added","No, because no buses were added"],"correct_option":1,"explanation":"The statement only describes two routes and gives no frequency information for the other six.","hint":"Compare the scope of the statement with the word “every.”"},
 {"category_id":"reasoning","topic_id":"non-verbal-reasoning","difficulty":"hard","question_text":"An arrow points north and rotates 90° clockwise at each step. Which way does it point after three rotations?","options":["North","East","South","West"],"correct_option":3,"explanation":"The sequence is east after one turn, south after two, and west after three.","hint":"Apply each quarter-turn in order."},

 {"category_id":"verbal","topic_id":"vocabulary","difficulty":"easy","question_text":"Choose the closest meaning of “concise.”","options":["Brief","Confusing","Decorative","Repetitive"],"correct_option":0,"explanation":"Concise writing expresses the necessary meaning in few words; “brief” is the closest choice.","hint":"Think of a short answer without unnecessary detail."},
 {"category_id":"verbal","topic_id":"sentence-correction","difficulty":"easy","question_text":"Choose the correct sentence.","options":["She go to class daily.","She goes to class daily.","She going to class daily.","She gone to class daily."],"correct_option":1,"explanation":"The singular third-person subject “she” takes “goes” in the simple present.","hint":"Check subject–verb agreement in the simple present."},
 {"category_id":"verbal","topic_id":"synonyms-antonyms","difficulty":"easy","question_text":"Choose the antonym of “expand.”","options":["Enlarge","Extend","Contract","Increase"],"correct_option":2,"explanation":"To contract is to become smaller, the opposite of expand.","hint":"Look for the word meaning to become smaller."},
 {"category_id":"verbal","topic_id":"fill-blanks","difficulty":"easy","question_text":"___ it was raining, the match continued.","options":["Although","Because","Therefore","Unless"],"correct_option":0,"explanation":"“Although” introduces the contrast between rain and the match continuing.","hint":"The two clauses express a contrast."},
 {"category_id":"verbal","topic_id":"idioms-phrases","difficulty":"easy","question_text":"What does “break the ice” mean in a social setting?","options":["Start a friendly conversation","End a meeting abruptly","Make a serious mistake","Avoid speaking"],"correct_option":0,"explanation":"The idiom means to ease initial awkwardness and help people begin interacting.","hint":"Think about what someone does to reduce social awkwardness."},
 {"category_id":"verbal","topic_id":"para-jumbles","difficulty":"medium","question_text":"Arrange these sentences: (A) The results were reviewed. (B) The team ran the survey. (C) The report was then published.","options":["A-B-C","B-A-C","C-B-A","B-C-A"],"correct_option":1,"explanation":"The survey must be run before its results are reviewed, and publication follows review.","hint":"Look for the action that must happen first and the word “then.”"},
 {"category_id":"verbal","topic_id":"sentence-completion","difficulty":"medium","question_text":"Despite the limited time, the group produced a ___ report.","options":["careless","thorough","irrelevant","unfinished"],"correct_option":1,"explanation":"“Despite” signals an unexpected positive result; “thorough” fits that contrast.","hint":"The connector contrasts limited time with a successful outcome."},
 {"category_id":"verbal","topic_id":"active-passive","difficulty":"medium","question_text":"Choose the passive form of “The analyst checked the figures.”","options":["The figures checked the analyst.","The figures were checked by the analyst.","The analyst was checked by the figures.","The figures are checking the analyst."],"correct_option":1,"explanation":"The object becomes the subject, and the past-tense passive uses “were checked.”","hint":"Keep past tense and make “the figures” the subject."},
 {"category_id":"verbal","topic_id":"direct-indirect","difficulty":"medium","question_text":"Choose the correct reported form: He said, “I am ready.”","options":["He said that I am ready.","He said that he was ready.","He says he had ready.","He said that he is ready yesterday."],"correct_option":1,"explanation":"With a past reporting verb, “I” changes to “he” and “am” commonly backshifts to “was.”","hint":"Adjust the speaker’s pronoun and reported tense."},
 {"category_id":"verbal","topic_id":"reading-comprehension","difficulty":"medium","question_text":"A pilot reduced delays at two stations. It was not tested elsewhere. Which conclusion is supported?","options":["Every station will have fewer delays","The pilot reduced delays at the two tested stations","The pilot caused delays elsewhere","The city should close other stations"],"correct_option":1,"explanation":"Only the outcome at the two tested stations is stated; broader claims are unsupported.","hint":"Choose only what the passage explicitly supports."},
 {"category_id":"verbal","topic_id":"error-spotting","difficulty":"hard","question_text":"Choose the grammatically correct sentence.","options":["Each of the reports contain a summary.","Each of the reports contains a summary.","Each reports contains a summary.","Each of reports contain a summary."],"correct_option":1,"explanation":"“Each” is singular and takes “contains”; “of the reports” does not change the subject number.","hint":"Identify the clause’s head subject, not the nearest noun."},
 {"category_id":"reasoning","topic_id":"statement-assumptions","difficulty":"hard","question_text":"A college offers late buses to attract more night-shift applicants. Which assumption supports the plan?","options":["Some target applicants value transport after hours","Every applicant owns a car","Late buses reduce tuition fees","Night classes are always full"],"correct_option":0,"explanation":"The plan can attract applicants through transport only if some target applicants value that service.","hint":"Ask what must be true for the proposed benefit to matter to applicants."},
 {"category_id":"verbal","topic_id":"one-word-substitution","difficulty":"hard","question_text":"What is a person who speaks several languages called?","options":["Anonymous","Multilingual","Monolingual","Anonymous speaker"],"correct_option":1,"explanation":"“Multilingual” describes someone who uses multiple languages.","hint":"The prefix “multi-” means many."},
 {"category_id":"verbal","topic_id":"tenses","difficulty":"hard","question_text":"By the time we arrived, the film ___.","options":["starts","has started","had started","will start"],"correct_option":2,"explanation":"The film started before another event in the past, so past perfect (“had started”) marks the earlier event.","hint":"Place both events on a past timeline."},
 {"category_id":"verbal","topic_id":"sentence-correction","difficulty":"hard","question_text":"Choose the sentence with parallel construction.","options":["The role requires planning, to coordinate and reporting.","The role requires planning, coordinating and reporting.","The role requires to plan, coordinating and report.","The role requires planning, coordination and to report."],"correct_option":1,"explanation":"All three items use the same gerund form: planning, coordinating and reporting.","hint":"Make the three items in the list grammatically match."},

 {"category_id":"data-interpretation","topic_id":"tables","difficulty":"easy","question_text":"A table shows 40 books sold on Monday and 55 on Tuesday. What is the absolute increase?","options":["10","15","20","25"],"correct_option":1,"explanation":"The absolute increase is 55 − 40 = 15 books.","hint":"Subtract the earlier value from the later value."},
 {"category_id":"data-interpretation","topic_id":"bar-graphs","difficulty":"easy","question_text":"A bar chart uses one grid interval for 5 units. A bar reaches 6 intervals. What value does it represent?","options":["11","25","30","35"],"correct_option":2,"explanation":"Six intervals at 5 units each represent 6 × 5 = 30 units.","hint":"Multiply the number of intervals by the scale."},
 {"category_id":"data-interpretation","topic_id":"pie-charts","difficulty":"easy","question_text":"What fraction of a pie chart is represented by a 90° sector?","options":["1/2","1/3","1/4","1/6"],"correct_option":2,"explanation":"90° out of 360° is 90/360 = 1/4 of the whole.","hint":"Divide the sector angle by 360°."},
 {"category_id":"data-interpretation","topic_id":"line-graphs","difficulty":"easy","question_text":"A value rises from 20 to 32 over four equal years. What is the average yearly increase?","options":["2","3","4","12"],"correct_option":1,"explanation":"The total rise is 12 over 4 years, so the average yearly increase is 3.","hint":"Divide the total change by the elapsed intervals."},
 {"category_id":"data-interpretation","topic_id":"mixed-graphs","difficulty":"easy","question_text":"A chart shows 200 items sold and 15% returned. How many items were returned?","options":["15","20","30","35"],"correct_option":2,"explanation":"15% of 200 is 0.15 × 200 = 30 items.","hint":"Convert 15% to 0.15 and multiply by the total."},
 {"category_id":"data-interpretation","topic_id":"caselets","difficulty":"medium","question_text":"In a group of 80 people, 45 read paper A and 35 read paper B. If 10 read neither, how many read both?","options":["10","15","20","25"],"correct_option":0,"explanation":"At least one = 80 − 10 = 70. By inclusion–exclusion, both = 45 + 35 − 70 = 10.","hint":"Use total who read at least one, then apply inclusion–exclusion."},
 {"category_id":"data-interpretation","topic_id":"data-comparison","difficulty":"medium","question_text":"Sales A rose from 80 to 100. Sales B rose from 120 to 150. Which had the greater percentage increase?","options":["A","B","They were equal","Cannot be determined"],"correct_option":2,"explanation":"A rose by 20/80 = 25%. B rose by 30/120 = 25%. The increases were equal.","hint":"Divide each increase by its own starting value."},
 {"category_id":"data-interpretation","topic_id":"tables","difficulty":"medium","question_text":"A table lists output as 120 units in Q1 and 150 units in Q2. What is the percentage increase from Q1 to Q2?","options":["20%","25%","30%","80%"],"correct_option":1,"explanation":"Increase = 30. Relative to Q1, 30/120 × 100 = 25%.","hint":"Use the earlier quarter as the denominator."},
 {"category_id":"data-interpretation","topic_id":"bar-graphs","difficulty":"medium","question_text":"A chart shows department totals of 24, 30 and 36. What is the mean total?","options":["28","30","32","90"],"correct_option":1,"explanation":"The sum is 90 and there are 3 departments, so the mean is 30.","hint":"Add the three values and divide by three."},
 {"category_id":"data-interpretation","topic_id":"pie-charts","difficulty":"medium","question_text":"A 72° sector represents how many people out of 500?","options":["72","80","100","120"],"correct_option":2,"explanation":"72/360 = 1/5; one fifth of 500 is 100 people.","hint":"Convert the angle to a fraction of the full circle."},
 {"category_id":"data-interpretation","topic_id":"line-graphs","difficulty":"hard","question_text":"A line chart shows values 40, 52 and 65 at the ends of three consecutive years. What is the percentage growth from the first to the last value?","options":["52.5%","60%","62.5%","65%"],"correct_option":2,"explanation":"Growth is 65 − 40 = 25. Relative to 40, 25/40 × 100 = 62.5%.","hint":"Compare the total change with the initial value."},
 {"category_id":"data-interpretation","topic_id":"caselets","difficulty":"hard","question_text":"A company’s 240 employees are split among A, B and C in the ratio 3:4:5. How many are in B?","options":["60","70","80","100"],"correct_option":2,"explanation":"The ratio has 12 parts, so each part is 240/12 = 20. B has 4 parts, or 80 employees.","hint":"Find the value of one ratio part."},
 {"category_id":"data-interpretation","topic_id":"mixed-graphs","difficulty":"hard","question_text":"A chart shows revenue of ₹500 thousand and expenses equal to 72% of revenue. What is the surplus?","options":["₹140 thousand","₹120 thousand","₹160 thousand","₹360 thousand"],"correct_option":0,"explanation":"Surplus is the remaining 28% of revenue: 0.28 × 500 = ₹140 thousand.","hint":"Subtract the expense share from 100% before multiplying."},
 {"category_id":"data-interpretation","topic_id":"data-comparison","difficulty":"hard","question_text":"A rose from 64 to 80, while B fell from 100 to 80. Which statement is correct?","options":["A rose 25%; B fell 20%","A rose 20%; B fell 25%","Both changed by 20%","Both changed by 25%"],"correct_option":0,"explanation":"A increased by 16/64 = 25%. B decreased by 20/100 = 20%.","hint":"Calculate each percentage against its own starting value."},
 {"category_id":"data-interpretation","topic_id":"tables","difficulty":"hard","question_text":"A table shows 40% of 250 applicants passed the first round; 30% of those passed the second. How many passed both rounds?","options":["25","30","40","75"],"correct_option":1,"explanation":"First-round passers = 0.4 × 250 = 100. Second-round passers = 0.3 × 100 = 30.","hint":"Apply the second percentage to the first-round passers, not to all applicants."},
 {"category_id":"quantitative","topic_id":"simplification","difficulty":"hard","question_text":"Evaluate 2/3 + 5/6.","options":["7/9","3/2","7/6","13/6"],"correct_option":1,"explanation":"Use denominator 6: 2/3 = 4/6, so the sum is 9/6 = 3/2.","hint":"Convert both fractions to a common denominator."},
 {"category_id":"quantitative","topic_id":"ages","difficulty":"hard","question_text":"A is twice B’s present age. In six years their ages will total 42. How old is B now?","options":["8","10","12","14"],"correct_option":1,"explanation":"Let B=x and A=2x. In six years: (x+6)+(2x+6)=42, so x=10.","hint":"The future total adds 12 to their current combined ages."},
 {"category_id":"quantitative","topic_id":"pipes-cisterns","difficulty":"hard","question_text":"A pipe fills a tank in 4 hours and a drain empties it in 12 hours. If both are open, how long to fill an empty tank?","options":["3 hours","4 hours","6 hours","8 hours"],"correct_option":2,"explanation":"Net rate = 1/4 − 1/12 = 1/6 tank per hour, so filling takes 6 hours.","hint":"Subtract the drain rate from the fill rate."},
 {"category_id":"quantitative","topic_id":"boats-streams","difficulty":"hard","question_text":"A boat travels downstream at 18 km/h and upstream at 10 km/h. What is its speed in still water?","options":["4 km/h","10 km/h","14 km/h","18 km/h"],"correct_option":2,"explanation":"Still-water speed is the average of downstream and upstream speeds: (18+10)/2 = 14 km/h.","hint":"Add the two directional speeds and divide by two."},
 {"category_id":"quantitative","topic_id":"permutations-combinations","difficulty":"hard","question_text":"How many ways can a first-place and second-place position be assigned among five candidates?","options":["10","15","20","25"],"correct_option":2,"explanation":"There are 5 choices for first place and 4 remaining choices for second: 5×4=20.","hint":"The positions are distinct, so order matters."},
 {"category_id":"quantitative","topic_id":"geometry-mensuration","difficulty":"hard","question_text":"What is the area of a rectangle 8 cm long and 5 cm wide?","options":["13 cm²","26 cm²","40 cm²","80 cm²"],"correct_option":2,"explanation":"Rectangle area = length × width = 8×5 = 40 cm².","hint":"Multiply length by width."},
 {"category_id":"quantitative","topic_id":"algebra","difficulty":"hard","question_text":"Solve 3(x−2)=2x+5.","options":["7","9","11","13"],"correct_option":2,"explanation":"Expand to 3x−6=2x+5. Subtract 2x and add 6 to get x=11.","hint":"Expand the bracket, then isolate x."},
 {"category_id":"reasoning","topic_id":"logical-puzzles","difficulty":"hard","question_text":"A, B and C each choose a different fruit from apple, mango and orange. B chooses apple and C does not choose orange. Which fruit does A choose?","options":["Apple","Mango","Orange","Cannot be determined"],"correct_option":3,"explanation":"B has apple, leaving mango and orange for A and C. Since C is not orange, C has mango and A has orange.","hint":"Assign B first, then apply C’s restriction."},
 {"category_id":"reasoning","topic_id":"statement-assumptions","difficulty":"hard","question_text":"A college adds late buses to attract more evening-program applicants. Which assumption is necessary to the proposal?","options":["Some prospective applicants value transport after class","Every applicant lives on campus","All evening programs are full","Bus fares determine tuition"],"correct_option":0,"explanation":"The proposal relies on late transport being useful to at least some of the intended applicants.","hint":"Ask what must matter to the people the proposal aims to attract."},
 {"category_id":"verbal","topic_id":"subject-verb-agreement","difficulty":"medium","question_text":"Which sentence uses the verb that agrees with “each”? ","options":["Each of the students have a card.","Each of the students has a card.","Each students has a card.","Each of students have a card."],"correct_option":1,"explanation":"“Each” is singular, so it takes the singular verb “has.” The plural noun inside the of-phrase does not change the subject.","hint":"Find the head subject before matching the verb."},
 {"category_id":"verbal","topic_id":"error-spotting","difficulty":"hard","question_text":"Choose the sentence with parallel structure.","options":["The role requires planning, to organize, and clear communication.","The role requires planning, organizing, and communicating clearly.","The role requires to plan, organization, and communicating clearly.","The role requires planning, organized, and clear communication."],"correct_option":1,"explanation":"The three listed responsibilities use matching gerund forms: planning, organizing, and communicating.","hint":"Compare the grammatical form of all three items in the series."}
]
$seed$::jsonb) as s(category_id text, topic_id text, difficulty text, question_text text, options jsonb, correct_option integer, explanation text, hint text)
on conflict (question_text) do nothing;

create or replace function public.get_aptitude_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.aptitude_attempts%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into v_attempt from public.aptitude_attempts
   where id = p_attempt_id and user_id = auth.uid();
  if not found then raise exception 'Attempt not found'; end if;
  return jsonb_build_object(
    'id',v_attempt.id,'mode',v_attempt.mode,'practiceMode',v_attempt.practice_mode,
    'testType',v_attempt.test_type,'topicIds',v_attempt.topic_ids,'difficulty',v_attempt.difficulty,
    'questionCount',v_attempt.question_count,'status',v_attempt.status,
    'durationSeconds',v_attempt.duration_seconds,'expiresAt',v_attempt.expires_at,
    'createdAt',v_attempt.created_at,'correctCount',v_attempt.correct_count,
    'incorrectCount',v_attempt.incorrect_count,'unansweredCount',v_attempt.unanswered_count,
    'score',v_attempt.score,'accuracy',v_attempt.accuracy,
    'timeTakenSeconds',v_attempt.time_taken_seconds,
    'questions',(
      select coalesce(jsonb_agg(
        jsonb_build_object('id',q.id,'topicId',q.topic_id,'categoryId',q.category_id,
          'difficulty',q.difficulty,'question',q.question_text,'options',q.options,'hint',q.hint)
        || case when v_attempt.status = 'submitted' then
          jsonb_build_object('correctOption',q.correct_option,'explanation',q.explanation)
          else '{}'::jsonb end order by picked.ordinality),'[]'::jsonb)
      from unnest(v_attempt.question_ids) with ordinality as picked(question_id,ordinality)
      join public.aptitude_questions q on q.id = picked.question_id
    ),
    'responses',(
      select coalesce(jsonb_agg(jsonb_build_object(
        'questionId',a.question_id,'selectedOption',a.selected_option,
        'flagged',a.flagged,'timeSpentSeconds',a.time_spent_seconds
      )),'[]'::jsonb)
      from public.aptitude_user_answers a where a.attempt_id = v_attempt.id and a.user_id = auth.uid()
    )
  );
end;
$$;

create or replace function public.start_aptitude_attempt(
  p_request_id uuid, p_mode text, p_practice_mode text, p_test_type text,
  p_topic_ids text[], p_difficulty text, p_question_count integer, p_duration_seconds integer,
  p_retry_question_ids uuid[] default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := auth.uid(); v_attempt_id uuid; v_ids uuid[];
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if p_mode not in ('practice','mock') or p_practice_mode not in ('learning','practice','timed') then raise exception 'Invalid practice mode'; end if;
  if p_test_type not in ('custom','general','tcs','infosys','wipro','accenture','campus') then raise exception 'Invalid test type'; end if;
  if p_difficulty not in ('easy','medium','hard','mixed') then raise exception 'Invalid difficulty'; end if;
  if p_question_count not between 1 and 60 then raise exception 'Choose from 1 to 60 questions'; end if;
  if p_duration_seconds not between 0 and 10800 then raise exception 'Invalid duration'; end if;
  if coalesce(cardinality(p_topic_ids),0)=0 or cardinality(p_topic_ids)>100 then raise exception 'Choose at least one topic'; end if;
  if exists (select 1 from unnest(p_topic_ids) x where not exists
      (select 1 from public.aptitude_topics t where t.id=x and t.active)) then raise exception 'Invalid topic selection'; end if;

  select id into v_attempt_id from public.aptitude_attempts
   where user_id=v_user and client_request_id=p_request_id;
  if v_attempt_id is not null then return public.get_aptitude_attempt(v_attempt_id); end if;

  with recent as (
    select distinct unnest(a.question_ids) question_id from public.aptitude_attempts a
    where a.user_id=v_user and a.status='submitted' and a.created_at>now()-interval '30 days'
  ), eligible as (
    select q.id,q.category_id,q.difficulty,(r.question_id is not null) was_recent,
      row_number() over(partition by q.category_id,q.difficulty order by (r.question_id is not null),random()) group_rank
    from public.aptitude_questions q left join recent r on r.question_id=q.id
    where q.active and q.topic_id=any(p_topic_ids)
      and (p_retry_question_ids is null or q.id=any(p_retry_question_ids))
      and (p_retry_question_ids is not null or p_difficulty='mixed' or q.difficulty=p_difficulty)
  )
  select array_agg(id order by group_rank,category_id,difficulty)
    into v_ids from (select id,category_id,difficulty,group_rank from eligible
      order by group_rank,category_id,difficulty limit p_question_count) chosen;
  if coalesce(cardinality(v_ids),0) < p_question_count then
    raise exception 'The question bank does not have enough active questions for this selection yet.';
  end if;

  insert into public.aptitude_attempts
    (user_id,mode,topic_ids,difficulty,question_count,correct_count,incorrect_count,
     unanswered_count,score,accuracy,time_taken_seconds,questions,responses,practice_mode,
     test_type,status,question_ids,duration_seconds,expires_at,client_request_id)
  values (v_user,p_mode,p_topic_ids,p_difficulty,p_question_count,0,0,p_question_count,0,0,0,
    '[]'::jsonb,'[]'::jsonb,p_practice_mode,p_test_type,'in_progress',v_ids,
    p_duration_seconds,case when p_duration_seconds>0 then now()+make_interval(secs=>p_duration_seconds) end,p_request_id)
  on conflict (user_id,client_request_id) where client_request_id is not null do nothing
  returning id into v_attempt_id;
  if v_attempt_id is null then
    select id into v_attempt_id from public.aptitude_attempts where user_id=v_user and client_request_id=p_request_id;
    return public.get_aptitude_attempt(v_attempt_id);
  end if;
  insert into public.aptitude_user_answers(attempt_id,question_id,user_id)
  select v_attempt_id,x,v_user from unnest(v_ids) x;
  return public.get_aptitude_attempt(v_attempt_id);
end;
$$;

create or replace function public.save_aptitude_response(
  p_attempt_id uuid,p_question_id uuid,p_selected_option smallint,p_flagged boolean,p_time_spent_seconds integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.aptitude_attempts%rowtype;
begin
  select * into v_attempt from public.aptitude_attempts
    where id=p_attempt_id and user_id=auth.uid() for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status<>'in_progress' then raise exception 'This attempt has already been submitted'; end if;
  if v_attempt.expires_at is not null and now()>=v_attempt.expires_at then raise exception 'The test time has expired'; end if;
  if not (p_question_id=any(v_attempt.question_ids)) then raise exception 'Question is not part of this attempt'; end if;
  if p_selected_option is not null and (p_selected_option<0 or p_selected_option>3) then raise exception 'Invalid option'; end if;
  if p_time_spent_seconds not between 0 and 3600 then raise exception 'Invalid question time'; end if;
  update public.aptitude_user_answers set selected_option=p_selected_option,
    flagged=coalesce(p_flagged,false),time_spent_seconds=p_time_spent_seconds,updated_at=now()
   where attempt_id=p_attempt_id and question_id=p_question_id and user_id=auth.uid();
  return jsonb_build_object('saved',true);
end;
$$;

create or replace function public.reveal_aptitude_answer(p_attempt_id uuid,p_question_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.aptitude_attempts%rowtype; v_answer smallint; v_explanation text; v_selected smallint;
begin
  select * into v_attempt from public.aptitude_attempts where id=p_attempt_id and user_id=auth.uid();
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status<>'in_progress' or v_attempt.practice_mode<>'learning' then raise exception 'Answer reveal is available only in Learning Mode'; end if;
  if not (p_question_id=any(v_attempt.question_ids)) then raise exception 'Question is not part of this attempt'; end if;
  select q.correct_option,q.explanation,a.selected_option into v_answer,v_explanation,v_selected
    from public.aptitude_questions q join public.aptitude_user_answers a
      on a.question_id=q.id and a.attempt_id=p_attempt_id and a.user_id=auth.uid()
    where q.id=p_question_id;
  if v_selected is null then raise exception 'Choose an answer before revealing the solution'; end if;
  return jsonb_build_object('correctOption',v_answer,'explanation',v_explanation,'isCorrect',v_answer=v_selected);
end;
$$;

create or replace function public.submit_aptitude_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.aptitude_attempts%rowtype; v_correct integer; v_incorrect integer; v_unanswered integer;
begin
  select * into v_attempt from public.aptitude_attempts where id=p_attempt_id and user_id=auth.uid() for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status='submitted' then return public.get_aptitude_attempt(p_attempt_id); end if;
  select count(*) filter(where a.selected_option=q.correct_option),
         count(*) filter(where a.selected_option is not null and a.selected_option<>q.correct_option),
         count(*) filter(where a.selected_option is null)
    into v_correct,v_incorrect,v_unanswered
    from unnest(v_attempt.question_ids) x
    join public.aptitude_questions q on q.id=x
    left join public.aptitude_user_answers a on a.attempt_id=p_attempt_id and a.question_id=q.id and a.user_id=auth.uid();
  update public.aptitude_attempts set status='submitted',correct_count=v_correct,incorrect_count=v_incorrect,
    unanswered_count=v_unanswered,score=v_correct,
    accuracy=round(100.0*v_correct/nullif(v_attempt.question_count,0),2),
    time_taken_seconds=least(v_attempt.duration_seconds, greatest(0,floor(extract(epoch from now()-v_attempt.created_at))::integer))
      + case when v_attempt.duration_seconds=0 then greatest(0,floor(extract(epoch from now()-v_attempt.created_at))::integer) else 0 end,
    questions=(select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'topicId',q.topic_id,
      'categoryId',q.category_id,'difficulty',q.difficulty,'question',q.question_text,
      'options',q.options,'correctOption',q.correct_option,'explanation',q.explanation,'hint',q.hint)
      order by x.ordinality),'[]'::jsonb)
      from unnest(v_attempt.question_ids) with ordinality x(id,ordinality)
      join public.aptitude_questions q on q.id=x.id),
    responses=(select coalesce(jsonb_agg(jsonb_build_object('questionId',a.question_id,
      'selectedOption',a.selected_option,'flagged',a.flagged,'timeSpentSeconds',a.time_spent_seconds)
      order by x.ordinality),'[]'::jsonb)
      from unnest(v_attempt.question_ids) with ordinality x(id,ordinality)
      join public.aptitude_user_answers a on a.attempt_id=p_attempt_id and a.question_id=x.id and a.user_id=auth.uid()),
    updated_at=now()
   where id=p_attempt_id and user_id=auth.uid();
  return public.get_aptitude_attempt(p_attempt_id);
end;
$$;

create or replace function public.list_aptitude_mistakes()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('attemptId',a.id,'attemptedAt',a.created_at,
    'questionId',q.id,'topicId',q.topic_id,'categoryId',q.category_id,'difficulty',q.difficulty,
    'question',q.question_text,'options',q.options,'correctOption',q.correct_option,
    'selectedOption',ua.selected_option,'explanation',q.explanation,'hint',q.hint)
    order by a.created_at desc),'[]'::jsonb)
  from public.aptitude_user_answers ua
  join public.aptitude_attempts a on a.id=ua.attempt_id and a.user_id=auth.uid() and a.status='submitted'
  join public.aptitude_questions q on q.id=ua.question_id
  where ua.user_id=auth.uid() and ua.selected_option is not null and ua.selected_option<>q.correct_option;
$$;

create or replace function public.list_aptitude_bookmarks()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'topicId',q.topic_id,
    'categoryId',q.category_id,'difficulty',q.difficulty,'question',q.question_text,'options',q.options)
    order by b.created_at desc),'[]'::jsonb)
  from public.aptitude_bookmarks b join public.aptitude_questions q on q.id=b.question_id and q.active
  where b.user_id=auth.uid();
$$;

create or replace function public.get_aptitude_daily_challenge()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_question uuid; v_result jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  insert into public.aptitude_daily_challenges(challenge_date,question_id)
  select current_date,q.id from public.aptitude_questions q where q.active
  order by md5(current_date::text||q.id::text) limit 1 on conflict(challenge_date) do nothing;
  select question_id into v_question from public.aptitude_daily_challenges where challenge_date=current_date;
  select jsonb_build_object('date',d.challenge_date,'attempted',da.user_id is not null,
    'selectedOption',da.selected_option,'isCorrect',da.is_correct,
    'question',jsonb_build_object('id',q.id,'topicId',q.topic_id,'categoryId',q.category_id,
      'difficulty',q.difficulty,'question',q.question_text,'options',q.options,
      'correctOption',case when da.user_id is not null then q.correct_option end,
      'explanation',case when da.user_id is not null then q.explanation end))
    into v_result from public.aptitude_daily_challenges d
    join public.aptitude_questions q on q.id=d.question_id
    left join public.aptitude_daily_attempts da on da.challenge_date=d.challenge_date and da.user_id=auth.uid()
    where d.challenge_date=current_date;
  return v_result;
end;
$$;

create or replace function public.submit_aptitude_daily_challenge(p_selected_option smallint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_q public.aptitude_questions%rowtype; v_attempt public.aptitude_daily_attempts%rowtype; v_inserted integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_selected_option not between 0 and 3 then raise exception 'Choose one of the available options'; end if;
  perform public.get_aptitude_daily_challenge();
  select q.* into v_q from public.aptitude_daily_challenges d
    join public.aptitude_questions q on q.id=d.question_id where d.challenge_date=current_date;
  insert into public.aptitude_daily_attempts(user_id,challenge_date,selected_option,is_correct)
    values(auth.uid(),current_date,p_selected_option,p_selected_option=v_q.correct_option)
    on conflict(user_id,challenge_date) do nothing;
  get diagnostics v_inserted = row_count;
  select * into v_attempt from public.aptitude_daily_attempts where user_id=auth.uid() and challenge_date=current_date;
  return jsonb_build_object('alreadyAttempted',v_inserted=0,
    'selectedOption',v_attempt.selected_option,'isCorrect',v_attempt.is_correct,
    'correctOption',v_q.correct_option,'explanation',v_q.explanation);
end;
$$;

revoke all on function public.get_aptitude_attempt(uuid),
  public.start_aptitude_attempt(uuid,text,text,text,text[],text,integer,integer,uuid[]),
  public.save_aptitude_response(uuid,uuid,smallint,boolean,integer),
  public.reveal_aptitude_answer(uuid,uuid),public.submit_aptitude_attempt(uuid),
  public.list_aptitude_mistakes(),public.list_aptitude_bookmarks(),
  public.get_aptitude_daily_challenge(),public.submit_aptitude_daily_challenge(smallint)
  from public, anon;
grant execute on function public.get_aptitude_attempt(uuid),
  public.start_aptitude_attempt(uuid,text,text,text,text[],text,integer,integer,uuid[]),
  public.save_aptitude_response(uuid,uuid,smallint,boolean,integer),
  public.reveal_aptitude_answer(uuid,uuid),public.submit_aptitude_attempt(uuid),
  public.list_aptitude_mistakes(),public.list_aptitude_bookmarks(),
  public.get_aptitude_daily_challenge(),public.submit_aptitude_daily_challenge(smallint)
  to authenticated;

commit;

