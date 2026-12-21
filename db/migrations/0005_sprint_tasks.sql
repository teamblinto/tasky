CREATE TABLE "sprint_tasks" (
	"sprint_id" text NOT NULL,
	"task_id" text NOT NULL,
	"out" boolean NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "sprint_tasks_sprint_id_task_id_pk" PRIMARY KEY("sprint_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "sprint_tasks" ADD CONSTRAINT "sprint_tasks_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_tasks" ADD CONSTRAINT "sprint_tasks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sprint_tasks_task_idx" ON "sprint_tasks" USING btree ("task_id");--> statement-breakpoint
-- The tasks of one sprint completed before this table existed ("Sprint 5", 2026-12-21): completing it had
-- cleared their sprint_id. Recovered from that transaction's WAL; the counts match its done_stats by department
-- and person (202 in it, 65 out of sprint) plus 6 in Trash. Only adds rows; nothing on a database without them.
INSERT INTO "sprint_tasks" ("sprint_id", "task_id", "out", "status")
SELECT s.id, t.id, v.out, v.status
FROM (VALUES
  (false, '4tsttytf26', '{2z95frvte7,hkbppcb55i,jaktrjjqy0,ydcrmz2mwm}'::text[]),
  (false, '7joeo20wk2', '{vpl8w1vfqn}'::text[]),
  (false, '92rkwmt8e4', '{6qps6amb5o,ibeut26h6p}'::text[]),
  (false, 'blocked', '{7pkley4hr0,wyxdtdsi2n}'::text[]),
  (false, 'done', '{02edb301em,0nl8tguflx,1iki1qkfrt,1urp8o3doq,23jn75rcz6,2r2flk4lf3,31u8zoa31o,4x2grj0ha9,57zjk6e69l,5n2inuootd,6slb32aumc,atz8pjzdcz,bc5ipau4jy,c9d6i384z5,d7flvurn1o,dm6wdwja8e,eo30uzmtfr,fpopf92h1b,frq1l2k5qn,gd4st0gwn6,gg0tcafxq3,h8azsusetw,hpttct0rb9,jq29dfskbo,mrlyr25vqn,mxs03xmnlx,myxm9wof7u,pv71zm0l17,q35k711zf5,sbmgs3kpa7,tdwum5y90l,tqemgq9qop,v24t9vdhy2,x4eenqrjpy,xf5327kcr9,zaz2imzrku}'::text[]),
  (false, 'od1298t2ew', '{2t78m1dpp9,apr09d8cn9,hvlm92760q}'::text[]),
  (false, 'progress', '{4fzuccao4e,dunw4to6ih,eunnm1jddn,fl15ut00ry,fuznwtn052,hcp8prrel3,hq2cm61a8q,meb7hafu5q,n0hjmx0ro9,ozlibfafh2,pz3gesez0u,qkvgutnlqt,sq6iopmjaw,we9roxqto0,y62534x1bh,z1h1on8wco,z28o5j7zdy}'::text[]),
  (false, 'review', '{02odcecu6d,08ecq2q8k3,0ekmc5bnwj,0r9qk5e6k2,122c83bpkl,131wk6m3e9,1bkla7jkca,28pje75il8,2e191emarn,2ipqaz8p9l,2ujv0monru,33ga60rl0x,38hclyj4rw,3yehilvc69,4dwz8q5ag8,4irlpyxlsu,4z1twx2j81,5t1n30q3ew,663zozk2d8,75j9u6f0x3,7ztb15tbx1,86alh28aee,9url95d7h5,a0o1vaz5b6,axmfzjnu3y,bai5jsz82b,bdw2sho286,c3orcgqwx1,d36i6do31u,dxmb1lcxp7,ehg4r71w1p,ehop3c69yu,eifuuemoo4,evxqlw4531,g95c0onr61,h6rwdx4ywz,hhpd42te6e,hye1l64zgq,iaiak0o1au,ig0q7zc08g,irnzshhx4r,jfdjffjqw1,k1nkp2zhwk,k2hdik95re,kab4mjasmw,kt9ue0t2gj,kyov2cuqm3,l5qpvchd47,l8nv9klfxb,lnb90eq47j,lvi4dxkh71,m3uy3wch8y,mv841jd5x9,n2p7gcr9bh,o2fx2o2px3,o4c0v1mt50,o70vjwae61,ovkvuiyimk,pl3ur6nkbh,pr4kdc6khf,q94gwo3w23,qt5yxeew5t,quhtkjaylm,qwlw43vk3f,qzy7k426oh,rqv9u5onrx,s626eyiiyt,s8acenza7f,spazkhxefn,ss3asej9cf,t55rp4oye8,u6zp72rd92,uhp18qxcw2,v14lyhzq3j,w8bb7d51b2,weylv8snxk,wf7w6v0va0,wt33ymwp2a,wvpquurncv,wy5vc4j2pg,xbnndaz9xj,yfxz6ti582,ys8012mg58,ywdo4cwt30,zogvs99sqq}'::text[]),
  (false, 'todo', '{05vkp3ockh,0e46lqp2l1,0qvf29vt7r,16sj4jrwzr,1kmfnuww95,1wvhv81dua,1xbrk4riu0,3cd1aktucm,43oruixat9,4twol368xj,6ks3vv7vwa,6wvdhtah3x,6xq7cphnfd,739zmekjyo,bukwwj6dz4,bvjnkj5k3g,c043547ffb,d95p3gsyo9,didvmvm73m,dk2kasznna,dpxetf8se2,e2uens3kpa,e48bxygys3,ffx4ru4xbl,fjqo7vjky3,fktzaqbsp7,g4dgm2hxy9,h2uvacuos3,hn09ofllhx,hsn1p1xoi1,i01865122e,it417fe51n,juy5j1you3,l3htz04tzz,la7h70ge32,lyzlwxwsno,mztp1z7ih2,n800ytou0r,nk5wr74znu,ov9mue9hjd,ovqfsob6mh,p17sib2e1u,s0em0ra25w,s0exeslfza,to0b8rolug,tztsfpac3y,ur3uk86dtg,v52b4z2j3h,vnbs9ntljt,vonsro5wz2,vscd3apqbc,whc7mnwvuw,x54i74q7nm,xgdkhm05xx,yqr2u0m1l5,ysh2t8dy5a}'::text[]),
  (true, '03qpw3l9bc', '{b8dhqbxxbk}'::text[]),
  (true, '24vuzl8s9e', '{3nwbxcl7wx}'::text[]),
  (true, '2l0sqsr8h4', '{uupobykqux}'::text[]),
  (true, 'done', '{0f00k99y29,chci11bs0f,f5n8bcmsp0,iknbe0l30r,r58wsl9w3b,uupyvqm58t,v7hytxkllh,whon84nc6a}'::text[]),
  (true, 'nslkdvniab', '{2522t69nn5,4239uo1ymc,t5h7h5fe00}'::text[]),
  (true, 'progress', '{bo29ybizfh,hsmp3mlb5m,l3ncgg56lt,m2zvb2jj9z,ood7gpmg34,q8w1aoh9rc,tdk8gy8mly,yn7plto0nx,zok5031scd}'::text[]),
  (true, 'review', '{2lebe8mwl3,2p4pkn8ano,30a94odc9w,4bqojqhbve,5t7t3om3sn,68263lls25,6c57g1w7l8,7wgaqcl2ws,8myj8o7spy,9kzjj5r31t,c19014d2rr,gw3d1vv6lt,h6jvzf5dtp,hm4nb39ibn,kjku1i6fs8,mc9ejqgvwe,mh23crwcsw,nmmp4o0urc,ntxpr0eh6u,nuz27s82ms,qg18gr8fke,rv1q8rch6z,t32ricuk8a,zfoqwfixvp}'::text[]),
  (true, 'todo', '{0c3831al1o,0m9jx7wsca,211qmtl9e2,3p496scj7j,5mqxuuhv4g,734q2ppga6,90m3nzbbac,acjfdunp3t,bfxnj19dkv,ci3b87h18c,fih03mx3ab,inpopt2qw7,kqm2r6eop5,npcxdp3rbk,o9zloq5vd6,orzz61yfzc,pydpjlg64z,qft40eu7a8,spx491gyx3,uehtwc3mn6}'::text[])
) AS v(out, status, ids)
JOIN "sprints" s ON s.id = 'yoafxgt9g5' AND s.status = 'done'
JOIN "tasks" t ON t.id = ANY(v.ids) AND t.workspace_id = s.workspace_id;--> statement-breakpoint
-- Every other completed sprint: what its tasks still say. Their status then is the one before its first change since.
INSERT INTO "sprint_tasks" ("sprint_id", "task_id", "out", "status")
SELECT s.id, t.id, t.sprint_id IS NULL,
  coalesce((SELECT a."from" #>> '{}' FROM "activity" a WHERE a.task_id = t.id AND a.type = 'status' AND a.at > s.done_at ORDER BY a.at LIMIT 1), t.status)
FROM "sprints" s
JOIN "tasks" t ON t.sprint_id = s.id OR (t.sprint_id IS NULL AND t.out_of_sprint = s.id)
WHERE s.status = 'done'
ON CONFLICT DO NOTHING;
