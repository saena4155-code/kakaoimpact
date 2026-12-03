
### 회원탈퇴 및 복구

- 같은 기관의 활성 지원자에게 그룹을 인계할 수 있습니다. 인계자를 비워 두면 기존 그룹을 비활성화하고 해당 투표를 종료합니다. 다른 참여자의 계정 및 응답은 보존됩니다.
- 카카오 연결 해제에는 서버 환경변수 `KAKAO_UNLINK_ADMIN_KEY`가 필요합니다. 비밀 저장소에 연결 끊기 권한만 가진 서비스 앱 어드민 키를 설정합니다. 해제 실패 시 내부 큐에 남아 서버가 다시 요청합니다.
- 탈퇴 원장은 계정 UUID, 인계 대상 UUID, 보관용 무작위 ID, 탈퇴 시각으로 구성됩니다. 계정 이름, 비밀번호, 로그인 토큰 및 카카오 ID는 원장에 포함하지 않습니다. 원장을 비공개 저장소에 정기적으로 내보내고 DB 백업과 분리해 암호화합니다.
- 복구 DB를 트래픽에 연결하기 전에 최신 비공개 원장을 재적용하고 외래키 및 삭제 계정의 부재를 검증합니다. 오래된 백업과 원장의 보존 기간 및 접근 권한은 운영 정책에서 확정합니다.

개발용 사본에서 실행할 수 있는 명령

```text
node server/tools/withdrawal-ledger.js export <current-db-copy> <private-ledger.json>
node server/tools/withdrawal-ledger.js replay <restored-db-copy> <private-ledger.json>
```

원장 파일을 Git이나 공개 스토리지에 저장하지 않습니다. 테스트 DB 및 테스트 Kakao 앱에서 검증한 뒤 운영 적용을 검토합니다.
