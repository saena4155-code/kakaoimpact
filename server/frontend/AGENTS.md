# 고루다 프론트엔드 디자인 시스템

- 색상, 글자 스타일, 아이콘의 기준은 [고루다 Figma Design System](https://www.figma.com/design/ep9TkIShfzILhVZQAG4szP/Design-System?node-id=94-939)이다.
- 공통 색상과 글자 스타일은 `design-system.css`의 `--ds-*` 토큰을 사용한다. 색상 원본은 Figma의 Color 페이지, 글자 스타일은 Foundation과 Components 페이지에서 확인한다.
- UI 아이콘은 Icon 페이지에서 해당 원본을 찾아 `icons/ds-*.svg`와 `.ds-icon`으로 재사용한다. 사용자 사진, 전시 이미지, 고루다와 외부 서비스의 공식 로고는 각 원본을 유지한다.
- 새 파일을 추가하는 경우 서버의 정적 파일 목록과 실제 화면의 로드 여부를 확인한다. 글자 스타일은 기존 큰 글씨 설정에서도 확인한다.
- 그림자·모서리·반투명 색은 `--ds-shadow-*`, `--ds-radius-*`, `--ds-opacity-*` 토큰을 쓰고, Figma Button·Card 컴포넌트는 `design-system.css`의 `.ds-btn-*`, `.ds-card*` 클래스로 맞춘다.
- 화면 배치와 버튼·카드 모양은 화면 시안([🎨 Design](https://www.figma.com/design/0aKAxj2Aq1sjhKLmJ4JEwn/))이 기준이다. Design System 파일에서 가져오는 것은 색상, 글자 스타일, 아이콘이고, 둘이 다르면 화면 시안을 따르고 `.ds-btn-*`·`.ds-card*`도 시안에 맞춘다.
- 입력칸(input, select, textarea)의 글자는 16px 이상으로 둔다. 16px보다 작으면 iPhone Safari가 입력할 때 화면을 확대하고, 앱이 새로고침되지 않아 확대가 다음 화면까지 남는다.
