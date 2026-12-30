export interface FormulaGroup {
  title: string;
  shortcut: string;
  example: { prompt: string; calculation: string; answer: string };
  definitions: string;
  formulas: readonly { name: string; tex: string; condition?: string }[];
}

// Keep this content out of the shared syllabus used by API handlers.
export const quantitativeSheets: Readonly<Record<string, readonly FormulaGroup[]>> = {
  'number-system': [
    {
      title: 'Divisibility tests',
      definitions: "N is a positive integer in base ten. S is its digit sum and A its alternating digit sum. Test the final k digits as a number.",
      shortcut: "For 11, alternate the signs.",
      example: { prompt: "Is 4,851 divisible by 11?", calculation: String.raw`4-8+5-1=0`, answer: String.raw`11\mid4851` },
      formulas: [
        { name: "Last digits", tex: String.raw`2,5,10:\ k=1\qquad 4:\ k=2\qquad 8:\ k=3`, condition: "The ending must be divisible by the specified divisor." },
        { name: "Digit sums", tex: String.raw`3\mid N\iff 3\mid S,\quad 9\mid N\iff 9\mid S` },
        { name: "Alternating sum", tex: String.raw`11\mid N\iff 11\mid A`, condition: "Zero counts as a multiple of 11." },
        { name: "Composite tests", tex: String.raw`6\mid N\iff 2\mid N\text{ and }3\mid N`, condition: "Combine divisors by multiplication only when coprime." },
        { name: "Test for seven", tex: String.raw`7\mid(10a+b)\iff 7\mid(a-2b)`, condition: "Remove the last digit b and subtract twice b from the remaining number a." },
      ],
    },
    {
      title: 'Factors and remainders',
      definitions: "Write N as a product of distinct primes p with exponents e. For division by m > 0, q is the integer quotient and r the remainder.",
      shortcut: "Add one to each prime exponent before multiplying.",
      example: { prompt: "Positive factors of 72", calculation: String.raw`72=2^3\cdot3^2`, answer: String.raw`(3+1)(2+1)=12` },
      formulas: [
        { name: "Prime form", tex: String.raw`N=\prod_i p_i^{e_i}` },
        { name: "Positive divisor count", tex: String.raw`\tau(N)=\prod_i(e_i+1)` },
        { name: "Sum of positive divisors", tex: String.raw`\sigma(N)=\prod_i\frac{p_i^{e_i+1}-1}{p_i-1}` },
        { name: "Division algorithm", tex: String.raw`N=mq+r,\quad 0\le r<m` },
        { name: "Remainder arithmetic", tex: String.raw`a\pm b\equiv r_a\pm r_b\pmod m,\quad ab\equiv r_ar_b\pmod m`, condition: "Reduce the result again modulo m." },
        { name: "Unit digit of a power", tex: String.raw`u=a^n\bmod 10`, condition: "For n positive, 0, 1, 5 and 6 stay fixed. Cycles for 4 and 9 have length 2. For 2, 3, 7 and 8 use length 4. A zero remainder selects the last digit in the cycle." },
      ],
    },
    {
      title: 'Finite sums',
      definitions: "n is the number of terms, starting with k = 1.",
      shortcut: "Pair the first term with the last.",
      example: { prompt: "Add 1 through 50", calculation: String.raw`25(1+50)`, answer: String.raw`1275` },
      formulas: [
        { name: "Natural numbers", tex: String.raw`\sum_{k=1}^n k=\frac{n(n+1)}{2}` },
        { name: "Squares", tex: String.raw`\sum_{k=1}^n k^2=\frac{n(n+1)(2n+1)}{6}` },
        { name: "Cubes", tex: String.raw`\sum_{k=1}^n k^3=\left(\frac{n(n+1)}{2}\right)^2` },
        { name: "Odd and even numbers", tex: String.raw`\sum_{k=1}^n(2k-1)=n^2,\quad\sum_{k=1}^n2k=n(n+1)` },
      ],
    },
  ],
  'simplification': [
    {
      title: 'Order and fractions',
      definitions: "Use real numbers with nonzero denominators. Work inside brackets first, then powers and roots. Multiplication and division share priority, as do addition and subtraction. Work left to right within each pair.",
      shortcut: "Cancel across products, never across sums.",
      example: { prompt: "Simplify a product", calculation: String.raw`\frac{14}{9}\cdot\frac3{7}`, answer: String.raw`\frac23` },
      formulas: [
        { name: "BODMAS example", tex: String.raw`18\div3\times2+4^2=6\times2+16=28` },
        { name: "Common denominator", tex: String.raw`\frac ab\pm\frac cd=\frac{ad\pm bc}{bd}` },
        { name: "Product and quotient", tex: String.raw`\frac ab\times\frac cd=\frac{ac}{bd},\quad\frac ab\div\frac cd=\frac{ad}{bc}`, condition: "Division also requires c nonzero." },
        { name: "Decimal conversion", tex: String.raw`0.d_1\ldots d_n=\frac{D}{10^n},\quad 0.\overline{d_1\ldots d_n}=\frac{D}{10^n-1}`, condition: "D is the integer formed by the n digits, including any leading zeros in the count." },
      ],
    },
    {
      title: 'Powers and surds',
      definitions: "Use positive bases a, b and integer root index n > 0. For square roots, a and b can also be zero unless in a denominator.",
      shortcut: "Extract the largest square factor.",
      example: { prompt: "Simplify a radical", calculation: String.raw`\sqrt{72}=\sqrt{36\cdot2}`, answer: String.raw`6\sqrt2` },
      formulas: [
        { name: "Exponent laws", tex: String.raw`a^m a^n=a^{m+n},\quad\frac{a^m}{a^n}=a^{m-n},\quad(a^m)^n=a^{mn}` },
        { name: "Zero, negative and fractional powers", tex: String.raw`a^0=1,\quad a^{-m}=\frac1{a^m},\quad a^{m/n}=\sqrt[n]{a^m}` },
        { name: "Root products", tex: String.raw`\sqrt{ab}=\sqrt a\sqrt b,\quad\sqrt{x^2}=\lvert x\rvert` },
        { name: "Conjugate rationalization", tex: String.raw`\frac1{\sqrt a+\sqrt b}=\frac{\sqrt a-\sqrt b}{a-b}`, condition: "Use for unequal a and b." },
        { name: "Square identities", tex: String.raw`(x\pm y)^2=x^2\pm2xy+y^2,\quad(x-y)(x+y)=x^2-y^2` },
      ],
    },
  ],
  'hcf-lcm': [
    {
      title: 'Prime factors',
      definitions: "H and L denote HCF and LCM of positive integers a and b. For each prime p, let i and j be its exponents, including zero.",
      shortcut: "Use the product shortcut for two positive integers only.",
      example: { prompt: "LCM of 12 and 18", calculation: String.raw`12\cdot18/\gcd(12,18)`, answer: String.raw`36` },
      formulas: [
        { name: "Lowest and highest powers", tex: String.raw`H=\prod_p p^{\min(i,j)},\quad L=\prod_p p^{\max(i,j)}` },
        { name: "Product relation", tex: String.raw`HL=ab`, condition: "Applies directly to two numbers only. For coprime numbers H = 1." },
        { name: "Euclidean step", tex: String.raw`\gcd(a,b)=\gcd(b,a\bmod b)`, condition: "Repeat until the second argument is zero. The first is the HCF." },
        { name: "Common remainder", tex: String.raw`H=\gcd(a-r,b-r)`, condition: "Largest divisor giving remainder r when H > r and both differences are positive." },
      ],
    },
    {
      title: 'Fractions and decimals',
      definitions: "Use positive fractions a/b and c/d in lowest terms. Use a common power of ten M to remove decimals.",
      shortcut: "Scale both decimals by the same power of ten, then undo it.",
      example: { prompt: "HCF of 1.2 and 1.8", calculation: String.raw`\gcd(12,18)/10`, answer: String.raw`0.6` },
      formulas: [
        { name: "HCF of fractions", tex: String.raw`H=\frac{\gcd(a,c)}{\operatorname{lcm}(b,d)}` },
        { name: "LCM of fractions", tex: String.raw`L=\frac{\operatorname{lcm}(a,c)}{\gcd(b,d)}` },
        { name: "Clearing decimals", tex: String.raw`\gcd(x,y)=\frac{\gcd(Mx,My)}{M}`, condition: "Scale the LCM back by M in the same way." },
      ],
    },
  ],
  'percentages': [
    {
      title: 'Parts and change',
      definitions: "B is the positive original base, P the part and F the final value. Use signed percentage rates, positive for growth and negative for decline.",
      shortcut: "Reverse a rise by dividing by its growth factor.",
      example: { prompt: "After a 25% rise the price is 150.", calculation: String.raw`150/1.25`, answer: String.raw`120` },
      formulas: [
        { name: "Percentage and part", tex: String.raw`p=100\frac PB,\quad P=\frac{pB}{100}` },
        { name: "Change from the base", tex: String.raw`r=100\frac{F-B}{B},\quad F=B\left(1+\frac r{100}\right)` },
        { name: "Reverse percentage", tex: String.raw`B=\frac{100F}{100+r}`, condition: "The final multiplier must be nonzero." },
      ],
    },
    {
      title: 'Repeated changes',
      definitions: "Each new rate applies to the previous result. Let x and y be signed percentage changes.",
      shortcut: "Equal percentage rise and fall always give a loss for nonzero rates.",
      example: { prompt: "Up 20%, then down 20%", calculation: String.raw`1.2\cdot0.8=0.96`, answer: String.raw`4\%\text{ loss}` },
      formulas: [
        { name: "Net percentage", tex: String.raw`r=x+y+\frac{xy}{100}` },
        { name: "Equal rise and fall", tex: String.raw`r=-\frac{x^2}{100}`, condition: "A rise of x percent followed by a fall of x percent." },
        { name: "Restore after a loss", tex: String.raw`g=\frac{100x}{100-x}`, condition: "Required gain percent after a loss of x percent, with 0 < x < 100." },
        { name: "Fixed expenditure", tex: String.raw`d=\frac{100x}{100+x}`, condition: "Required quantity reduction percent after a price increase of x percent." },
      ],
    },
  ],
  'profit-loss': [
    {
      title: 'Cost and sale',
      definitions: "C is total cost including expenses, S selling price, P profit and L loss. Use C > 0 and quote rates on cost unless stated otherwise.",
      shortcut: "Use cost as the profit percentage base.",
      example: { prompt: "Buy at 240, sell at 300.", calculation: String.raw`100(300-240)/240`, answer: String.raw`25\%` },
      formulas: [
        { name: "Profit and loss", tex: String.raw`P=S-C,\quad L=C-S`, condition: "Use the positive difference appropriate to the transaction." },
        { name: "Percentage rates", tex: String.raw`p=\frac{100P}{C},\quad \ell=\frac{100L}{C}` },
        { name: "Selling price", tex: String.raw`S=C\left(1+\frac p{100}\right)\quad\text{or}\quad S=C\left(1-\frac\ell{100}\right)` },
        { name: "Recover cost", tex: String.raw`C=\frac{100S}{100+p}\quad\text{or}\quad C=\frac{100S}{100-\ell}`, condition: "For loss below 100 percent." },
      ],
    },
    {
      title: 'Markups and discounts',
      definitions: "M is marked price, m markup percent on cost, and d discount percent on marked price.",
      shortcut: "Multiply successive price factors.",
      example: { prompt: "Cost 100, markup 50%, discount 20%.", calculation: String.raw`100(1.5)(0.8)`, answer: String.raw`120` },
      formulas: [
        { name: "Marked price", tex: String.raw`M=C\left(1+\frac m{100}\right)` },
        { name: "Discount and sale", tex: String.raw`D=M-S,\quad d=\frac{100D}{M},\quad S=M\left(1-\frac d{100}\right)` },
        { name: "Successive discounts", tex: String.raw`d_{\rm net}=d_1+d_2-\frac{d_1d_2}{100}` },
        { name: "Net profit percent", tex: String.raw`p=m-d-\frac{md}{100}`, condition: "A negative result indicates loss." },
      ],
    },
  ],
  'ratio-proportion': [
    {
      title: 'Ratios and shares',
      definitions: "Compare positive quantities in the same units. a, b and c are ratio weights and T is the total.",
      shortcut: "Add ratio parts before dividing.",
      example: { prompt: "Split 84 in the ratio 3 to 4.", calculation: String.raw`84/7=12`, answer: String.raw`36:48` },
      formulas: [
        { name: "Equivalent ratios", tex: String.raw`a:b=ka:kb,\quad k>0` },
        { name: "Partition a total", tex: String.raw`A=\frac{aT}{a+b},\quad B=\frac{bT}{a+b}` },
        { name: "Compound ratio", tex: String.raw`(a:b)\times(c:d)=ac:bd` },
        { name: "Link two ratios", tex: String.raw`A:B=a:b,\ B:C=c:d\Rightarrow A:B:C=ac:bc:bd` },
      ],
    },
    {
      title: 'Proportion',
      definitions: "k is a constant of proportionality. Only one input changes unless a combined relation is specified.",
      shortcut: "For inverse proportion keep the product fixed.",
      example: { prompt: "6 identical pumps take 8 h. Time for 4 pumps", calculation: String.raw`6\cdot8/4`, answer: String.raw`12\text{ h}` },
      formulas: [
        { name: "Cross multiplication", tex: String.raw`a:b=c:d\iff ad=bc` },
        { name: "Direct proportion", tex: String.raw`y=kx,\quad\frac{y_1}{y_2}=\frac{x_1}{x_2}` },
        { name: "Inverse proportion", tex: String.raw`y=\frac{k}{x},\quad x_1y_1=x_2y_2` },
        { name: "Mean and third proportionals", tex: String.raw`a:x=x:b\Rightarrow x=\sqrt{ab},\quad a:b=b:c\Rightarrow c=\frac{b^2}{a}` },
      ],
    },
  ],
  'partnership': [
    {
      title: 'Capital exposure',
      definitions: "C is money invested and t is time in matching units. W measures capital multiplied by time. Assume returns are shared by investment unless agreed otherwise.",
      shortcut: "Cancel common money and time units first.",
      example: { prompt: "Invest 4k for 6 months and 3k for 12.", calculation: String.raw`24:36`, answer: String.raw`2:3` },
      formulas: [
        { name: "Constant investment", tex: String.raw`W_i=C_it_i` },
        { name: "Changing capital", tex: String.raw`W_i=\sum_j C_{ij}t_{ij}`, condition: "Use the actual balance in each non-overlapping interval j." },
        { name: "Equal durations", tex: String.raw`W_A:W_B=C_A:C_B` },
        { name: "Equal capital", tex: String.raw`W_A:W_B=t_A:t_B` },
      ],
    },
    {
      title: 'Profit distribution',
      definitions: "P is the total profit, S a prior salary or commission, and p_i the investment share for partner i.",
      shortcut: "Remove fixed fees before dividing the balance.",
      example: { prompt: "Profit 950, fee 50, first share 2 of 5 parts.", calculation: String.raw`(950-50)\cdot2/5`, answer: String.raw`360` },
      formulas: [
        { name: "Individual share", tex: String.raw`p_i=(P-S)\frac{W_i}{\sum_j W_j}`, condition: "Add any agreed salary separately to its recipient. Use S = 0 if none." },
        { name: "Missing duration", tex: String.raw`\frac{t_A}{t_B}=\frac{p_A C_B}{p_B C_A}`, condition: "For constant investments and nonzero shares." },
      ],
    },
  ],
  'average': [
    {
      title: 'Means',
      definitions: "x is an observation, n the count and w a nonnegative weight. Total weight must be positive.",
      shortcut: "Weight each mean by its group size.",
      example: { prompt: "2 scores average 60 and 3 average 80.", calculation: String.raw`(2\cdot60+3\cdot80)/5`, answer: String.raw`72` },
      formulas: [
        { name: "Arithmetic mean", tex: String.raw`\bar x=\frac{\sum_{i=1}^n x_i}{n},\quad T=n\bar x` },
        { name: "Weighted mean", tex: String.raw`\bar x_w=\frac{\sum_i w_ix_i}{\sum_i w_i}` },
        { name: "Combined groups", tex: String.raw`\bar x=\frac{n_1\bar x_1+n_2\bar x_2}{n_1+n_2}`, condition: "Use disjoint groups. Do not average the means unless sizes agree." },
      ],
    },
    {
      title: 'Changes to a group',
      definitions: "A is the old mean of n items, B the new mean, x the outgoing value and y the incoming value.",
      shortcut: "The change in total is group size times mean change.",
      example: { prompt: "Replace 12 by 27 in a group of five.", calculation: String.raw`(27-12)/5`, answer: String.raw`+3` },
      formulas: [
        { name: "Replacement", tex: String.raw`B=A+\frac{y-x}{n},\quad y=x+n(B-A)` },
        { name: "Addition", tex: String.raw`B=\frac{nA+y}{n+1}` },
        { name: "Removal", tex: String.raw`B=\frac{nA-x}{n-1}`, condition: "Requires n > 1." },
      ],
    },
  ],
  'ages': [
    {
      title: 'Time shifts',
      definitions: "A and B are present ages. Use t years from now and a negative t for the past. Ages at the stated time must be nonnegative.",
      shortcut: "The age gap never changes.",
      example: { prompt: "Today 30 and 18. Gap in 7 years", calculation: String.raw`37-25`, answer: String.raw`12\text{ yr}` },
      formulas: [
        { name: "Future and past", tex: String.raw`A_{\rm future}=A+t,\quad A_{\rm past}=A-t`, condition: "Here t is a positive duration." },
        { name: "Fixed difference", tex: String.raw`(A+t)-(B+t)=A-B` },
        { name: "Group total", tex: String.raw`S_t=S_0+nt`, condition: "n people remain in the group throughout." },
      ],
    },
    {
      title: 'Age ratios',
      definitions: "Let a:b be a given ratio with positive denominator. Use the same time reference for both people.",
      shortcut: "Divide the age gap by the difference of ratio parts.",
      example: { prompt: "Ratio 5 to 3, gap 8 years.", calculation: String.raw`8/(5-3)=4`, answer: String.raw`20,\ 12\text{ yr}` },
      formulas: [
        { name: "Given present total S", tex: String.raw`A=\frac{aS}{a+b},\quad B=\frac{bS}{a+b}` },
        { name: "Given difference D", tex: String.raw`A=\frac{aD}{a-b},\quad B=\frac{bD}{a-b}`, condition: "D = A minus B and a differs from b." },
        { name: "When a ratio holds", tex: String.raw`\frac{A+t}{B+t}=\frac ab\Rightarrow t=\frac{aB-bA}{b-a}`, condition: "Requires unequal ratio terms and B + t positive." },
      ],
    },
  ],
  'simple-interest': [
    {
      title: 'Principal and amount',
      definitions: "P is principal, r annual percent rate, t time in years, I interest and A final amount. Interest is always on the original principal.",
      shortcut: "Convert months to years before using annual rates.",
      example: { prompt: "2000 at 6% for 9 months.", calculation: String.raw`2000\cdot0.06\cdot9/12`, answer: String.raw`90` },
      formulas: [
        { name: "Simple interest", tex: String.raw`I=\frac{Prt}{100}` },
        { name: "Amount", tex: String.raw`A=P+I=P\left(1+\frac{rt}{100}\right)` },
        { name: "Months and days", tex: String.raw`t=\frac m{12},\quad t=\frac d{365}`, condition: "Use the stated day-count convention for d days." },
      ],
    },
    {
      title: 'Find unknowns',
      definitions: "Use nonzero denominators. For a target multiple k, A equals k times P.",
      shortcut: "Divide interest by one year's interest to find time.",
      example: { prompt: "Earn 300 on 1500 at 5% simple.", calculation: String.raw`300/(1500\cdot0.05)`, answer: String.raw`4\text{ yr}` },
      formulas: [
        { name: "Principal", tex: String.raw`P=\frac{100I}{rt}=\frac{100A}{100+rt}` },
        { name: "Rate and duration", tex: String.raw`r=\frac{100I}{Pt},\quad t=\frac{100I}{Pr}` },
        { name: "Time for a multiple", tex: String.raw`t=\frac{100(k-1)}{r}`, condition: "Doubling takes 100 divided by r years." },
      ],
    },
  ],
  'compound-interest': [
    {
      title: 'Compounding intervals',
      definitions: "P is principal, r nominal annual percent rate, t years, A final amount and m periods per year. Use complete periods unless another rule is stated.",
      shortcut: "When doubling frequency, halve the periodic rate.",
      example: { prompt: "1000 at 10% nominal, half-yearly for a year.", calculation: String.raw`1000(1.05)^2`, answer: String.raw`1102.50` },
      formulas: [
        { name: "Interest earned", tex: String.raw`I=A-P` },
        { name: "Annual", tex: String.raw`A=P\left(1+\frac r{100}\right)^t` },
        { name: "Half-yearly", tex: String.raw`A=P\left(1+\frac r{200}\right)^{2t}` },
        { name: "Quarterly", tex: String.raw`A=P\left(1+\frac r{400}\right)^{4t}` },
        { name: "General and effective rates", tex: String.raw`A=P\left(1+\frac r{100m}\right)^{mt},\quad r_{\rm eff}=100\left[\left(1+\frac r{100m}\right)^m-1\right]` },
      ],
    },
    {
      title: 'Growth and decline',
      definitions: "Use a separate multiplier per period. d is a positive annual depreciation percentage below 100.",
      shortcut: "For depreciation multiply the retained fractions.",
      example: { prompt: "500 loses 10% each year for two years.", calculation: String.raw`500(0.9)^2`, answer: String.raw`405` },
      formulas: [
        { name: "Depreciated value", tex: String.raw`V=P\left(1-\frac d{100}\right)^t` },
        { name: "Changing annual rates", tex: String.raw`A=P\prod_i\left(1+\frac{r_i}{100}\right)` },
        { name: "Two-year excess over simple interest", tex: String.raw`I_{\rm compound}-I_{\rm simple}=P\left(\frac r{100}\right)^2`, condition: "Same principal and annual rate with annual compounding." },
      ],
    },
  ],
  'time-work': [
    {
      title: 'Basic work formulas',
      definitions: "W is work, r constant rate, t elapsed time. For one job A and B take x and y days.",
      shortcut: "Convert days to work per day before adding.",
      example: { prompt: "One worker takes 12 days. Share in 3 days", calculation: String.raw`3/12`, answer: String.raw`\frac14` },
      formulas: [
        { name: "Rate triangle", tex: String.raw`W=rt,\quad r=W/t,\quad t=W/r` },
        { name: "Daily share", tex: String.raw`r_A=1/x,\quad W_A=t/x` },
      ],
    },
    {
      title: 'LCM method',
      definitions: "Let L be total units for integer times x and y. Add outputs for independent workers.",
      shortcut: "Choose total units divisible by every time.",
      example: { prompt: "A takes 12 days and B takes 18.", calculation: String.raw`L=36,\quad 36/(3+2)`, answer: String.raw`7.2\text{ days}` },
      formulas: [
        { name: "Units per day", tex: String.raw`L=\operatorname{lcm}(x,y),\quad a=L/x,\ b=L/y` },
        { name: "Days together", tex: String.raw`T=L/(a+b)=xy/(x+y)` },
      ],
    },
    {
      title: 'Three-person teams',
      definitions: "A, B and C finish one job in T days. Rates are jobs per day.",
      shortcut: "Subtract known rates from the joint rate.",
      example: { prompt: "Together 6 days, A takes 18 and B takes 36.", calculation: String.raw`1/6-1/18-1/36=1/12`, answer: String.raw`T_C=12` },
      formulas: [
        { name: "Joint rate", tex: String.raw`1/T=r_A+r_B+r_C` },
        { name: "Unknown worker", tex: String.raw`r_C=1/T-r_A-r_B` },
      ],
    },
    {
      title: 'Leaving midway',
      definitions: "Both work for d days, then A finishes alone. Rates are jobs per day. R is unfinished work.",
      shortcut: "Subtract completed work only once.",
      example: { prompt: "A takes 10 days, B takes 15. B leaves after 3 days.", calculation: String.raw`1-3(1/10+1/15)=1/2`, answer: String.raw`5\text{ more days}` },
      formulas: [
        { name: "First phase", tex: String.raw`W=d(r_A+r_B),\quad R=1-W` },
        { name: "Extra days", tex: String.raw`t=R/r_A` },
      ],
    },
    {
      title: 'Worker-days',
      definitions: "M workers, D days. Equal productivity and hours per day for the same job.",
      shortcut: "Double the workforce to halve the days.",
      example: { prompt: "8 workers take 15 days. Time for 12", calculation: String.raw`8\cdot15/12`, answer: String.raw`10\text{ days}` },
      formulas: [
        { name: "Man–day rule", tex: String.raw`M_1D_1=M_2D_2` },
      ],
    },
    {
      title: 'Equivalent workforce',
      definitions: "M men and F women. Use only a given rate relationship. If p men equal q women, each man has q/p times the rate r of one woman.",
      shortcut: "Convert everyone to one unit of efficiency.",
      example: { prompt: "Given 2 men do the work of 3 women. Convert 4 men plus 5 women.", calculation: String.raw`4(3/2)+5`, answer: String.raw`11\text{ units}` },
      formulas: [
        { name: "Units and output", tex: String.raw`N=Mq/p+F,\quad R=Nr` },
      ],
    },
    {
      title: 'Worker-hours',
      definitions: "h hours per day, e output per person-hour. Compare equal jobs.",
      shortcut: "Compare total worker-hours for the same output.",
      example: { prompt: "6 people work 8 h daily for 5 days. Time for 10 at 6 h daily", calculation: String.raw`240/(10\cdot6)`, answer: String.raw`4\text{ days}` },
      formulas: [
        { name: "Work", tex: String.raw`W=MDhe` },
        { name: "Man–day–hour rule", tex: String.raw`M_1D_1h_1e_1=M_2D_2h_2e_2` },
      ],
    },
    {
      title: 'Efficiency versus time',
      definitions: "A takes x days and B takes y. A is k percent faster than B.",
      shortcut: "Invert the efficiency ratio to get the time ratio.",
      example: { prompt: "A works 50% faster than B. B takes 12 days.", calculation: String.raw`12/1.5`, answer: String.raw`8\text{ days}` },
      formulas: [
        { name: "Inverse ratio", tex: String.raw`r_A\!:\!r_B=y\!:\!x` },
        { name: "New completion time", tex: String.raw`x=y\cdot100/(100+k)` },
      ],
    },
    {
      title: 'Alternate days',
      definitions: "A starts. Take the largest n leaving positive work R after n two-day cycles. For a final partial day assume divisible work.",
      shortcut: "Stop before the final cycle and check each turn.",
      example: { prompt: "A takes 4 days and B takes 6. A begins.", calculation: String.raw`1-2(1/4+1/6)=1/6`, answer: String.raw`4+\frac23\text{ days}` },
      formulas: [
        { name: "Cycle and remainder", tex: String.raw`c=r_A+r_B,\quad R=1-nc` },
        { name: "Final turn if R is at most A’s rate", tex: String.raw`t=2n+R/r_A` },
        { name: "Otherwise", tex: String.raw`t=2n+1+(R-r_A)/r_B` },
      ],
    },
    {
      title: 'Exam shortcuts',
      definitions: "T is joint time, x is A’s solo time, T less than x. Split total pay P by output over actual days worked.",
      shortcut: "Split wages by actual output, including time.",
      example: { prompt: "Rates 2 and 3, days 3 and 4. Divide 900.", calculation: String.raw`6:12=1:2`, answer: String.raw`300,\ 600` },
      formulas: [
        { name: "Find B directly", tex: String.raw`y=xT/(x-T)` },
        { name: "Remaining job", tex: String.raw`W_{\rm left}=1-\sum_i r_it_i` },
        { name: "Wage split", tex: String.raw`p_i=P\frac{r_it_i}{\sum_j r_jt_j}` },
      ],
    },
  ],
  'pipes-cisterns': [
    {
      title: 'Inlets and outlets',
      definitions: "Treat one full tank as one unit. Each inlet fills it in x hours and each outlet drains it in y hours at constant rates.",
      shortcut: "Treat drains as negative pipes.",
      example: { prompt: "Fill in 4 h, empty in 12 h.", calculation: String.raw`1/4-1/12=1/6`, answer: String.raw`6\text{ h}` },
      formulas: [
        { name: "Signed rates", tex: String.raw`r_{\rm in}=\frac1x,\quad r_{\rm out}=-\frac1y` },
        { name: "All pipes open", tex: String.raw`R=\sum_i\frac1{x_i}-\sum_j\frac1{y_j}` },
        { name: "Two inlets", tex: String.raw`T=\frac{xy}{x+y}`, condition: "Here x and y are both filling times." },
        { name: "Inlet and drain", tex: String.raw`T=\frac{xy}{y-x}`, condition: "Fills from empty only if x < y." },
      ],
    },
    {
      title: 'Leaks and partial tanks',
      definitions: "f is the initial filled fraction. R is the net fraction per hour. Keep water level between empty and full.",
      shortcut: "Subtract the slower net rate from the inlet rate.",
      example: { prompt: "Full in 5 h, or 6 h with leak.", calculation: String.raw`1/5-1/6=1/30`, answer: String.raw`30\text{ h to drain}` },
      formulas: [
        { name: "Time to fill", tex: String.raw`T=\frac{1-f}{R},\quad R>0` },
        { name: "Time to empty", tex: String.raw`T=\frac{f}{-R},\quad R<0` },
        { name: "Leak alone", tex: String.raw`L=\frac{xT}{T-x}`, condition: "An inlet takes x hours alone and T > x hours with the leak." },
      ],
    },
  ],
  'speed-distance': [
    {
      title: 'Motion and units',
      definitions: "d is distance, t elapsed time and v speed. Use matching units and positive times.",
      shortcut: "Cancel 1000 metres against 3600 seconds.",
      example: { prompt: "Convert 72 km/h.", calculation: String.raw`72\cdot5/18`, answer: String.raw`20\text{ m/s}` },
      formulas: [
        { name: "Basic relation", tex: String.raw`d=vt,\quad v=\frac dt,\quad t=\frac dv` },
        { name: "Speed conversions", tex: String.raw`1\ \mathrm{km/h}=\frac5{18}\ \mathrm{m/s},\quad 1\ \mathrm{m/s}=\frac{18}5\ \mathrm{km/h}` },
        { name: "Fixed distance", tex: String.raw`t_1:t_2=v_2:v_1` },
      ],
    },
    {
      title: 'Relative and average speed',
      definitions: "u and v are speed magnitudes along a line. For a meeting or pursuit, g is the initial gap and c positive closing speed.",
      shortcut: "Use the harmonic mean for equal distances.",
      example: { prompt: "Out at 40 and back at 60 km/h.", calculation: String.raw`2(40)(60)/(40+60)`, answer: String.raw`48\text{ km/h}` },
      formulas: [
        { name: "Closing speed", tex: String.raw`c=u+v\ \text{(approaching)},\quad c=u-v\ \text{(pursuit, }u>v\text{)}` },
        { name: "Meeting time", tex: String.raw`t=\frac gc` },
        { name: "Entire journey", tex: String.raw`\bar v=\frac{\sum_i d_i}{\sum_i t_i}`, condition: "Include stops in elapsed time." },
        { name: "Equal distances", tex: String.raw`\bar v=\frac{2uv}{u+v}` },
        { name: "Equal durations", tex: String.raw`\bar v=\frac{u+v}{2}` },
      ],
    },
  ],
  'trains': [
    {
      title: 'Single train',
      definitions: "L is train length, P platform or tunnel length, v train speed. Use metres and metres per second for time in seconds.",
      shortcut: "Add platform length before dividing.",
      example: { prompt: "120 m train, 180 m platform, speed 15 m/s.", calculation: String.raw`(120+180)/15`, answer: String.raw`20\text{ s}` },
      formulas: [
        { name: "Passing a pole", tex: String.raw`t=\frac Lv` },
        { name: "Clearing a platform", tex: String.raw`t=\frac{L+P}{v}` },
        { name: "Recover train speed", tex: String.raw`v=\frac{P}{t_{\rm platform}-t_{\rm pole}}`, condition: "Same train speed for both crossings." },
      ],
    },
    {
      title: 'Moving targets',
      definitions: "u is the other speed. L1 and L2 denote train lengths. Start timing at first contact and finish when the tails clear.",
      shortcut: "For a full crossing add both train lengths.",
      example: { prompt: "100 m and 140 m trains approach at 12 and 18 m/s.", calculation: String.raw`240/(12+18)`, answer: String.raw`8\text{ s}` },
      formulas: [
        { name: "Passing a moving person", tex: String.raw`t=\frac{L}{v+u}\quad\text{or}\quad t=\frac{L}{\lvert v-u\rvert}`, condition: "Add for opposite directions and subtract for the same direction." },
        { name: "Opposite trains", tex: String.raw`t=\frac{L_1+L_2}{v+u}` },
        { name: "Overtaking", tex: String.raw`t=\frac{L_1+L_2}{\lvert v-u\rvert}`, condition: "Speeds must differ and the faster train must start behind." },
      ],
    },
  ],
  'boats-streams': [
    {
      title: 'Effective speed',
      definitions: "b is boat speed in still water and c the stream speed. Assume a constant current with b greater than c for upstream travel.",
      shortcut: "Halve the speed difference for the current.",
      example: { prompt: "Downstream 18, upstream 10 km/h.", calculation: String.raw`(18-10)/2`, answer: String.raw`4\text{ km/h}` },
      formulas: [
        { name: "Downstream", tex: String.raw`D=b+c` },
        { name: "Upstream", tex: String.raw`U=b-c` },
        { name: "Still-water speed", tex: String.raw`b=\frac{D+U}{2}` },
        { name: "Stream speed", tex: String.raw`c=\frac{D-U}{2}` },
      ],
    },
    {
      title: 'Travel times',
      definitions: "d is the one-way distance on the same stretch of water.",
      shortcut: "Calculate the two legs separately.",
      example: { prompt: "24 km each way at 12 and 8 km/h.", calculation: String.raw`24/12+24/8`, answer: String.raw`5\text{ h}` },
      formulas: [
        { name: "Time in each direction", tex: String.raw`t_d=\frac d{b+c},\quad t_u=\frac d{b-c}` },
        { name: "Return trip", tex: String.raw`T=t_d+t_u=\frac{2bd}{b^2-c^2}` },
        { name: "Round-trip average", tex: String.raw`\bar v=\frac{2DU}{D+U}=\frac{b^2-c^2}{b}` },
      ],
    },
  ],
  'mixtures-alligation': [
    {
      title: 'Combining quantities',
      definitions: "q is quantity and c is concentration as a fraction or price per unit. Use the same units throughout and assume quantities add.",
      shortcut: "Use opposite differences for alligation.",
      example: { prompt: "Mix 20% and 50% solutions to get 30%.", calculation: String.raw`(50-30):(30-20)`, answer: String.raw`2:1` },
      formulas: [
        { name: "Weighted concentration", tex: String.raw`C=\frac{q_1c_1+q_2c_2}{q_1+q_2}` },
        { name: "Alligation", tex: String.raw`q_1:q_2=(c_2-C):(C-c_1)`, condition: "Use when c1 < C < c2. The lower concentration is listed first." },
        { name: "Pure component", tex: String.raw`M=qC`, condition: "Use C as a fraction for the amount of solute." },
      ],
    },
    {
      title: 'Dilution and replacement',
      definitions: "V is initial volume, x volume added or replaced and n the number of identical operations. Mix thoroughly between operations.",
      shortcut: "Mix thoroughly before each replacement.",
      example: { prompt: "Start with 100 L milk. Replace 20 L with water twice.", calculation: String.raw`100(1-20/100)^2`, answer: String.raw`64\text{ L milk}` },
      formulas: [
        { name: "Add pure solvent", tex: String.raw`C_f=C_0\frac{V}{V+x}` },
        { name: "Repeated replacement with solvent", tex: String.raw`M_n=M_0\left(1-\frac{x}{V}\right)^n`, condition: "Remove x of mixture then restore the original volume. Require 0 to V inclusive." },
        { name: "Replacement with concentration k", tex: String.raw`C_n=k+(C_0-k)\left(1-\frac{x}{V}\right)^n` },
      ],
    },
  ],
  'permutations-combinations': [
    {
      title: 'Ordered arrangements',
      definitions: "n is the number of distinct objects and r the number of positions. Use nonnegative integers with r at most n unless repetition is allowed.",
      shortcut: "Divide by factorials for identical letters.",
      example: { prompt: "Distinct orders of LEVEL", calculation: String.raw`5!/(2!2!)`, answer: String.raw`30` },
      formulas: [
        { name: "Factorial", tex: String.raw`n!=n(n-1)!,\quad 0!=1`, condition: "Recurrence applies for n positive." },
        { name: "Permutations", tex: String.raw`{}^nP_r=\frac{n!}{(n-r)!}` },
        { name: "Repetition allowed", tex: String.raw`N=n^r`, condition: "Each position independently admits all n choices." },
        { name: "Identical groups", tex: String.raw`N=\frac{n!}{n_1!n_2!\cdots n_k!}`, condition: "Group sizes sum to n and objects within a group are indistinguishable." },
        { name: "Circular arrangements", tex: String.raw`N=(n-1)!`, condition: "For positive n, rotations count as one but reflections remain distinct." },
      ],
    },
    {
      title: 'Unordered selections',
      definitions: "Order is ignored. A selection may be paired with its complement.",
      shortcut: "Choose the smaller of r and its complement.",
      example: { prompt: "Select 8 of 10 people.", calculation: String.raw`\binom{10}{8}=\binom{10}{2}`, answer: String.raw`45` },
      formulas: [
        { name: "Selections", tex: String.raw`{n\choose r}=\frac{n!}{r!(n-r)!}={n\choose n-r}` },
        { name: "Arrange a selection", tex: String.raw`{}^nP_r=r!{n\choose r}` },
        { name: "With replacement", tex: String.raw`N={n+r-1\choose r}`, condition: "Select r items from n positive types with unlimited supply." },
        { name: "All subsets", tex: String.raw`\sum_{r=0}^n{n\choose r}=2^n` },
      ],
    },
  ],
  'probability': [
    {
      title: 'Events',
      definitions: "S is the sample space. A and B are events, and the superscript c denotes a complement.",
      shortcut: "Use the complement for at least one.",
      example: { prompt: "At least one head in 3 independent fair tosses.", calculation: String.raw`1-(1/2)^3`, answer: String.raw`7/8` },
      formulas: [
        { name: "Equally likely outcomes", tex: String.raw`P(A)=\frac{\lvert A\rvert}{\lvert S\rvert},\quad 0\le P(A)\le1`, condition: "Requires a finite nonempty space with equal outcome probabilities." },
        { name: "Complement", tex: String.raw`P(A^c)=1-P(A)` },
        { name: "Either event", tex: String.raw`P(A\cup B)=P(A)+P(B)-P(A\cap B)`, condition: "For mutually exclusive events the intersection has probability zero." },
        { name: "At least one success", tex: String.raw`P(X\ge1)=1-(1-p)^n`, condition: "n independent trials, each with success probability p." },
      ],
    },
    {
      title: 'Conditional and dependent events',
      definitions: "A condition restricts the sample space. Divide only by positive probabilities.",
      shortcut: "Update both counts after each draw.",
      example: { prompt: "Two reds without replacement from 3 red and 2 blue.", calculation: String.raw`\frac35\cdot\frac24`, answer: String.raw`3/10` },
      formulas: [
        { name: "Conditional probability", tex: String.raw`P(A\mid B)=\frac{P(A\cap B)}{P(B)}` },
        { name: "Dependent events", tex: String.raw`P(A\cap B)=P(A)P(B\mid A)` },
        { name: "Independent events", tex: String.raw`P(A\cap B)=P(A)P(B)` },
        { name: "Total probability", tex: String.raw`P(B)=P(B\mid A)P(A)+P(B\mid A^c)P(A^c)` },
        { name: "Bayes rule", tex: String.raw`P(A\mid B)=\frac{P(B\mid A)P(A)}{P(B)}` },
      ],
    },
  ],
  'progressions': [
    {
      title: 'Arithmetic progression',
      definitions: "a is the first term, d common difference, n positive term index and S the sum of the first n terms.",
      shortcut: "Count gaps, not terms.",
      example: { prompt: "Tenth term from 7 with step 3.", calculation: String.raw`7+9(3)`, answer: String.raw`34` },
      formulas: [
        { name: "General term", tex: String.raw`a_n=a+(n-1)d` },
        { name: "Sum", tex: String.raw`S_n=\frac n2[2a+(n-1)d]=\frac n2(a+a_n)` },
        { name: "Arithmetic mean", tex: String.raw`A=\frac{x+y}{2}`, condition: "Insert A between x and y to form three consecutive terms." },
      ],
    },
    {
      title: 'Geometric progression',
      definitions: "r is the common ratio and a the first term. The geometric mean formula uses positive x and y.",
      shortcut: "Check the common ratio before summing.",
      example: { prompt: "Sum 2, 6, 18 and 54.", calculation: String.raw`2(3^4-1)/(3-1)`, answer: String.raw`80` },
      formulas: [
        { name: "General term", tex: String.raw`a_n=ar^{n-1}` },
        { name: "Finite sum", tex: String.raw`S_n=a\frac{1-r^n}{1-r}`, condition: "For r = 1 use n times a." },
        { name: "Infinite sum", tex: String.raw`S_\infty=\frac a{1-r},\quad\lvert r\rvert<1` },
        { name: "Geometric mean", tex: String.raw`G=\sqrt{xy}` },
      ],
    },
    {
      title: 'Harmonic progression',
      definitions: "The reciprocals form an arithmetic progression with difference d. All denominators must be nonzero.",
      shortcut: "Take reciprocals to turn HP into AP.",
      example: { prompt: "Harmonic mean of 4 and 12.", calculation: String.raw`2/(1/4+1/12)`, answer: String.raw`6` },
      formulas: [
        { name: "General term", tex: String.raw`h_n=\frac{1}{1/h_1+(n-1)d}` },
        { name: "Harmonic mean", tex: String.raw`H=\frac{2xy}{x+y},\quad G^2=AH`, condition: "For two positive values, H is at most G and G is at most A." },
      ],
    },
  ],
  'algebra': [
    {
      title: 'Identities',
      definitions: "x and y are real numbers. Match upper or lower signs consistently.",
      shortcut: "Use a nearby round number.",
      example: { prompt: "Multiply 97 by 103.", calculation: String.raw`100^2-3^2`, answer: String.raw`9991` },
      formulas: [
        { name: "Squares", tex: String.raw`(x\pm y)^2=x^2\pm2xy+y^2` },
        { name: "Difference of squares", tex: String.raw`x^2-y^2=(x-y)(x+y)` },
        { name: "Cube expansion", tex: String.raw`(x\pm y)^3=x^3\pm3x^2y+3xy^2\pm y^3` },
        { name: "Sum and difference of cubes", tex: String.raw`x^3\pm y^3=(x\pm y)(x^2\mp xy+y^2)` },
      ],
    },
    {
      title: 'Equations',
      definitions: "a, b and c are coefficients. Use nonzero a for the linear and quadratic formulas.",
      shortcut: "Look for factors with the required sum and product.",
      example: { prompt: "Solve x squared minus 5x plus 6 equals zero.", calculation: String.raw`(x-2)(x-3)=0`, answer: String.raw`x=2,3` },
      formulas: [
        { name: "Linear equation", tex: String.raw`ax+b=0\Rightarrow x=-\frac ba` },
        { name: "Quadratic roots", tex: String.raw`ax^2+bx+c=0\Rightarrow x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}` },
        { name: "Discriminant", tex: String.raw`D=b^2-4ac`, condition: "Positive gives two real roots, zero a repeated root and negative no real roots." },
        { name: "Sum and product of roots", tex: String.raw`\alpha+\beta=-\frac ba,\quad\alpha\beta=\frac ca` },
      ],
    },
    {
      title: 'Logarithms',
      definitions: "Arguments x and y must be positive. Bases b and c must be positive and different from one.",
      shortcut: "Rewrite both sides using the same base.",
      example: { prompt: "Log base 2 of 32.", calculation: String.raw`2^5=32`, answer: String.raw`\log_2 32=5` },
      formulas: [
        { name: "Definition", tex: String.raw`\log_b x=t\iff b^t=x` },
        { name: "Products and quotients", tex: String.raw`\log_b(xy)=\log_b x+\log_b y,\quad\log_b\frac xy=\log_b x-\log_b y` },
        { name: "Powers and base change", tex: String.raw`\log_b x^k=k\log_b x,\quad\log_b x=\frac{\log_c x}{\log_c b}` },
      ],
    },
  ],
  'geometry-mensuration': [
    {
      title: 'Angles and triangles',
      definitions: "A is area, P perimeter, a, b, c side lengths and h perpendicular height. Angles use degrees.",
      shortcut: "For a right triangle use the legs as base and height.",
      example: { prompt: "Right triangle, legs 6 and 8 cm.", calculation: String.raw`\frac12(6)(8)`, answer: String.raw`24\text{ cm}^2` },
      formulas: [
        { name: "Line and full turn", tex: String.raw`\theta_{\rm line}=180^\circ,\quad\theta_{\rm turn}=360^\circ` },
        { name: "Polygon angles", tex: String.raw`S=(n-2)180^\circ,\quad E=\frac{360^\circ}{n}`, condition: "S is the interior sum of a simple n-gon. E is one exterior angle of a regular n-gon." },
        { name: "Triangle", tex: String.raw`\alpha+\beta+\gamma=180^\circ,\quad A=\frac{bh}{2},\quad P=a+b+c` },
        { name: "Right triangle", tex: String.raw`c^2=a^2+b^2`, condition: "c is the hypotenuse." },
        { name: "Heron formula", tex: String.raw`s=\frac{a+b+c}{2},\quad A=\sqrt{s(s-a)(s-b)(s-c)}` },
        { name: "Equilateral triangle", tex: String.raw`A=\frac{\sqrt3}{4}a^2,\quad h=\frac{\sqrt3}{2}a` },
      ],
    },
    {
      title: 'Circles and quadrilaterals',
      definitions: "r is radius and theta the central angle in degrees. L and w are length and width. Use perpendicular heights.",
      shortcut: "A doubled radius quadruples area.",
      example: { prompt: "Area of a circle of diameter 14 cm.", calculation: String.raw`\pi(14/2)^2`, answer: String.raw`49\pi\text{ cm}^2` },
      formulas: [
        { name: "Circle", tex: String.raw`A=\pi r^2,\quad P=2\pi r` },
        { name: "Sector", tex: String.raw`A=\frac{\theta}{360^\circ}\pi r^2,\quad l=\frac{\theta}{360^\circ}2\pi r`, condition: "l is the arc length. Add two radii for the sector perimeter." },
        { name: "Rectangle and square", tex: String.raw`A=Lw,\quad P=2(L+w),\quad d=\sqrt{L^2+w^2}`, condition: "d is the diagonal. For a square set L equal to w." },
        { name: "Parallelogram", tex: String.raw`A=bh,\quad P=2(a+b)` },
        { name: "Rhombus", tex: String.raw`A=\frac{d_1d_2}{2},\quad P=4a`, condition: "The diagonals have lengths d1 and d2." },
        { name: "Trapezium", tex: String.raw`A=\frac{(a+b)h}{2},\quad P=a+b+c+d`, condition: "a and b are the parallel sides." },
      ],
    },
    {
      title: 'Volumes and surface areas',
      definitions: "V is volume, S total surface area and C curved area. Use radius r, height h and slant height l for right circular solids.",
      shortcut: "Multiply base area by perpendicular height for a cylinder.",
      example: { prompt: "Radius 3 cm and height 5 cm.", calculation: String.raw`\pi(3^2)(5)`, answer: String.raw`45\pi\text{ cm}^3` },
      formulas: [
        { name: "Cuboid", tex: String.raw`V=Lwh,\quad S=2(Lw+wh+hL)` },
        { name: "Cube", tex: String.raw`V=a^3,\quad S=6a^2` },
        { name: "Cylinder", tex: String.raw`V=\pi r^2h,\quad C=2\pi rh,\quad S=2\pi r(h+r)` },
        { name: "Cone", tex: String.raw`l=\sqrt{r^2+h^2},\quad V=\frac{\pi r^2h}{3},\quad C=\pi rl,\quad S=\pi r(l+r)` },
        { name: "Sphere", tex: String.raw`V=\frac43\pi r^3,\quad S=4\pi r^2` },
        { name: "Hemisphere", tex: String.raw`V=\frac23\pi r^3,\quad C=2\pi r^2,\quad S=3\pi r^2` },
      ],
    },
  ],
};
